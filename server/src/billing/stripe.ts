import Stripe from "stripe";
import type { Config } from "../config.js";
import type { Tier, Workspace } from "../domain.js";
import { GRACE_PERIOD_DAYS } from "../plans.js";
import type { Store } from "../store/types.js";

export function stripeClient(config: Config): Stripe {
  if (!config.stripe.secretKey) throw new Error("STRIPE_SECRET_KEY is not set");
  return new Stripe(config.stripe.secretKey);
}

export function priceForTier(config: Config, tier: Exclude<Tier, "free">): string {
  const price = tier === "pro" ? config.stripe.pricePro : config.stripe.priceCompany;
  if (!price) throw new Error(`STRIPE_PRICE_${tier.toUpperCase()} is not set`);
  return price;
}

export function tierForPrice(config: Config, priceId: string | undefined): Tier | undefined {
  if (!priceId) return undefined;
  if (priceId === config.stripe.pricePro) return "pro";
  if (priceId === config.stripe.priceCompany) return "company";
  return undefined;
}

export async function createCheckoutUrl(
  stripe: Stripe,
  config: Config,
  workspace: Workspace,
  tier: Exclude<Tier, "free">,
): Promise<string> {
  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    line_items: [{ price: priceForTier(config, tier), quantity: 1 }],
    client_reference_id: workspace.id,
    customer: workspace.stripeCustomerId,
    metadata: { workspaceId: workspace.id, tier },
    subscription_data: { metadata: { workspaceId: workspace.id } },
    allow_promotion_codes: true,
    success_url: `${config.publicUrl}/dashboard?upgraded=1`,
    cancel_url: `${config.publicUrl}/billing`,
  });
  if (!session.url) throw new Error("Stripe did not return a checkout URL");
  return session.url;
}

export async function createPortalUrl(stripe: Stripe, config: Config, workspace: Workspace): Promise<string> {
  if (!workspace.stripeCustomerId) throw new Error("No billing account yet. Upgrade first.");
  const session = await stripe.billingPortal.sessions.create({
    customer: workspace.stripeCustomerId,
    return_url: `${config.publicUrl}/billing`,
  });
  return session.url;
}

const graceFrom = (now: Date) => new Date(now.getTime() + GRACE_PERIOD_DAYS * 86_400_000);
const idOf = (x: string | { id: string } | null | undefined) => (typeof x === "string" ? x : x?.id);

/**
 * Applies a verified Stripe webhook event to the workspace's plan. Kept free of HTTP and signature
 * code so it can be unit-tested with plain event objects.
 */
export async function applyStripeEvent(store: Store, config: Config, event: Stripe.Event, now = new Date()): Promise<void> {
  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object;
      const workspaceId = session.client_reference_id ?? session.metadata?.workspaceId;
      if (!workspaceId) return;
      const tier = session.metadata?.tier as Tier | undefined;
      await store.updateWorkspace(workspaceId, {
        stripeCustomerId: idOf(session.customer),
        stripeSubscriptionId: idOf(session.subscription),
        ...(tier === "pro" || tier === "company" ? { tier, graceUntil: undefined } : {}),
      });
      return;
    }
    case "customer.subscription.created":
    case "customer.subscription.updated": {
      const sub = event.data.object;
      const workspace = await findWorkspace(store, idOf(sub.customer), sub.metadata?.workspaceId);
      if (!workspace) return;
      const tier = tierForPrice(config, sub.items.data[0]?.price.id);
      if (sub.status === "active" || sub.status === "trialing") {
        await store.updateWorkspace(workspace.id, {
          ...(tier ? { tier } : {}),
          stripeSubscriptionId: sub.id,
          stripeCustomerId: idOf(sub.customer),
          graceUntil: undefined,
        });
      } else if (sub.status === "past_due" || sub.status === "unpaid") {
        if (!workspace.graceUntil) await store.updateWorkspace(workspace.id, { graceUntil: graceFrom(now) });
      } else if (sub.status === "canceled" || sub.status === "incomplete_expired") {
        await store.updateWorkspace(workspace.id, { tier: "free", stripeSubscriptionId: undefined, graceUntil: graceFrom(now) });
      }
      return;
    }
    case "customer.subscription.deleted": {
      const sub = event.data.object;
      const workspace = await findWorkspace(store, idOf(sub.customer), sub.metadata?.workspaceId);
      if (!workspace) return;
      await store.updateWorkspace(workspace.id, { tier: "free", stripeSubscriptionId: undefined, graceUntil: graceFrom(now) });
      return;
    }
    case "invoice.payment_failed": {
      const invoice = event.data.object;
      const workspace = await findWorkspace(store, idOf(invoice.customer));
      if (workspace && !workspace.graceUntil) await store.updateWorkspace(workspace.id, { graceUntil: graceFrom(now) });
      return;
    }
    default:
      return;
  }
}

async function findWorkspace(store: Store, customerId?: string, workspaceId?: string) {
  if (customerId) {
    const w = await store.getWorkspaceByStripeCustomer(customerId);
    if (w) return w;
  }
  return workspaceId ? store.getWorkspace(workspaceId) : undefined;
}
