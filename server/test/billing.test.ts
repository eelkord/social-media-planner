import type Stripe from "stripe";
import { describe, expect, it } from "vitest";
import { applyStripeEvent } from "../src/billing/stripe.js";
import * as svc from "../src/services/app-services.js";
import { testServices } from "./helpers.js";

const event = (type: string, object: unknown) => ({ type, data: { object } }) as unknown as Stripe.Event;
const sub = (status: string, price: string) => ({
  id: "sub_1",
  customer: "cus_1",
  status,
  metadata: {},
  items: { data: [{ price: { id: price } }] },
});

describe("stripe events", () => {
  it("upgrades on checkout, switches tier on update, and downgrades with grace on cancel", async () => {
    const s = testServices();
    const { workspace } = await svc.signUp(s, "Acme");
    const now = new Date("2026-12-14T00:00:00Z");

    await applyStripeEvent(
      s.store,
      s.config,
      event("checkout.session.completed", { client_reference_id: workspace.id, customer: "cus_1", subscription: "sub_1", metadata: { tier: "pro" } }),
    );
    expect(await s.store.getWorkspace(workspace.id)).toMatchObject({ tier: "pro", stripeCustomerId: "cus_1" });

    await applyStripeEvent(s.store, s.config, event("customer.subscription.updated", sub("active", "price_company")));
    expect((await s.store.getWorkspace(workspace.id))!.tier).toBe("company");

    await applyStripeEvent(s.store, s.config, event("customer.subscription.deleted", sub("canceled", "price_company")), now);
    const w = (await s.store.getWorkspace(workspace.id))!;
    expect(w.tier).toBe("free");
    expect(w.graceUntil?.toISOString()).toBe("2026-12-21T00:00:00.000Z");
  });

  it("starts a grace period on failed payment and clears it once active", async () => {
    const s = testServices();
    const { workspace } = await svc.signUp(s, "Acme");
    await s.store.updateWorkspace(workspace.id, { tier: "pro", stripeCustomerId: "cus_1" });

    await applyStripeEvent(s.store, s.config, event("invoice.payment_failed", { customer: "cus_1" }));
    expect((await s.store.getWorkspace(workspace.id))!.graceUntil).toBeInstanceOf(Date);

    await applyStripeEvent(s.store, s.config, event("customer.subscription.updated", sub("active", "price_pro")));
    expect((await s.store.getWorkspace(workspace.id))!.graceUntil).toBeUndefined();
  });
});
