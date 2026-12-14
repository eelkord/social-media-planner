import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express, { type NextFunction, type Request, type Response } from "express";
import type Stripe from "stripe";
import { applyStripeEvent, createCheckoutUrl, createPortalUrl } from "../billing/stripe.js";
import { PLATFORMS, type Platform, type Workspace } from "../domain.js";
import { buildMcpServer } from "../mcp/server.js";
import { adapters } from "../platforms/index.js";
import { PlanLimitError, PLANS, planFor, writableBrandIds } from "../plans.js";
import * as svc from "../services/app-services.js";
import { esc, page } from "./html.js";
import { ingestMetaWebhook, verifyMetaSignature } from "./webhooks.js";

declare module "express-serve-static-core" {
  interface Request {
    workspace?: Workspace;
    rawBody?: Buffer;
  }
}

const COOKIE = "smp_key";

function cookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

function setKeyCookie(res: Response, key: string, secure: boolean) {
  res.setHeader(
    "set-cookie",
    `${COOKIE}=${encodeURIComponent(key)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}${secure ? "; Secure" : ""}`,
  );
}

const isPlatform = (p: string): p is Platform => (PLATFORMS as string[]).includes(p);

export function createApp(s: svc.Services, opts: { stripe?: Stripe } = {}) {
  const app = express();
  const secure = s.config.publicUrl.startsWith("https://");

  // Keep the raw body for webhook signature checks.
  app.use(express.json({ limit: "2mb", verify: (req, _res, buf) => ((req as Request).rawBody = buf) }));
  app.use(express.urlencoded({ extended: false }));

  const bearerAuth = async (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization ?? "";
    const key = header.startsWith("Bearer ") ? header.slice(7) : undefined;
    const workspace = key ? await svc.workspaceForApiKey(s, key) : undefined;
    if (!workspace) {
      res.status(401).json({ error: "Missing or invalid API key. Create one at /dashboard." });
      return;
    }
    req.workspace = workspace;
    next();
  };

  const cookieAuth = async (req: Request, res: Response, next: NextFunction) => {
    const key = cookie(req, COOKIE);
    const workspace = key ? await svc.workspaceForApiKey(s, key) : undefined;
    if (!workspace) {
      res.redirect("/login");
      return;
    }
    req.workspace = workspace;
    next();
  };

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  // ---------- MCP (Claude plugin connector) ----------
  app.post("/mcp", bearerAuth, async (req, res) => {
    const server = buildMcpServer(s, req.workspace!.id);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.all("/mcp", (_req, res) => {
    res.status(405).set("allow", "POST").json({ error: "Use POST" });
  });

  // ---------- pages ----------
  app.get("/", (_req, res) => {
    const plans = Object.values(PLANS)
      .map(
        (p) => `<div class="card"><h3>${esc(p.name)}</h3><p><strong>$${p.priceCents / 100}</strong>/month</p>
        <p>${p.maxBrands === null ? "Unlimited brands" : `${p.maxBrands} brand${p.maxBrands === 1 ? "" : "s"}`}</p></div>`,
      )
      .join("");
    res.send(
      page(
        "Home",
        `<h1>Run Instagram, Facebook, YouTube, TikTok and WhatsApp from Claude</h1>
        <p class="muted">Schedule posts, read analytics and answer comments and DMs, with Claude drafting every reply.</p>
        <p><a class="btn" href="/signup">Start free</a> &nbsp; <a href="/login">Log in</a></p>
        <div class="plans">${plans}</div>`,
      ),
    );
  });

  // Required by Meta, Google and TikTok app reviews. Replace with your real policy and terms before submitting.
  app.get("/privacy", (_req, res) => {
    res.send(
      page(
        "Privacy policy",
        `<h1>Privacy policy</h1><p class="muted">Draft: replace before submitting app reviews.</p>
        <p>We store the social accounts you connect, access tokens (encrypted), scheduled posts, and messages delivered to us by platform webhooks, only to provide the service. We do not sell data. Disconnecting an account deletes its tokens. Contact us to delete your workspace and all its data.</p>`,
      ),
    );
  });
  app.get("/terms", (_req, res) => {
    res.send(page("Terms", `<h1>Terms of service</h1><p class="muted">Draft: replace before launch.</p>`));
  });

  app.get("/signup", (_req, res) => {
    res.send(
      page(
        "Sign up",
        `<h1>Create your workspace</h1><form method="post" action="/signup">
         <p><input name="name" placeholder="Company or your name" required></p><button>Create free workspace</button></form>`,
      ),
    );
  });

  app.post("/signup", async (req, res) => {
    const name = String(req.body?.name ?? "").trim() || "My workspace";
    const { apiKey } = await svc.signUp(s, name);
    setKeyCookie(res, apiKey, secure);
    res.send(
      page(
        "Your API key",
        `<h1>Workspace created</h1>
        <div class="card"><p>Your API key (shown once). The Claude plugin asks for it on install:</p>
        <p><code>${esc(apiKey)}</code></p></div>
        <p><a class="btn" href="/dashboard">Go to dashboard</a></p>`,
      ),
    );
  });

  app.get("/login", (_req, res) => {
    res.send(
      page("Log in", `<h1>Log in</h1><form method="post" action="/login"><p><input name="key" placeholder="smp_…" size="50" required></p><button>Log in</button></form>`),
    );
  });

  app.post("/login", async (req, res) => {
    const key = String(req.body?.key ?? "").trim();
    if (!(await svc.workspaceForApiKey(s, key))) {
      res.status(401).send(page("Log in", `<p>That key didn't work. <a href="/login">Try again</a></p>`));
      return;
    }
    setKeyCookie(res, key, secure);
    res.redirect("/dashboard");
  });

  app.get("/dashboard", cookieAuth, async (req, res) => {
    const w = req.workspace!;
    const plan = planFor(w);
    const brands = await s.store.listBrands(w.id);
    const writable = writableBrandIds(w, brands);
    const brandCards = await Promise.all(
      brands.map(async (b) => {
        const accounts = await s.store.listAccounts(b.id);
        const rows = PLATFORMS.map((p) => {
          const connected = accounts.filter((a) => a.platform === p);
          const label = connected.length ? connected.map((a) => esc(a.displayName)).join(", ") : `<span class="muted">not connected</span>`;
          return `<li><strong>${p}</strong>: ${label} · <a href="/oauth/${p}/start?brandId=${esc(b.id)}">${connected.length ? "reconnect" : "connect"}</a></li>`;
        }).join("");
        return `<div class="card"><h3>${esc(b.name)}${writable.has(b.id) ? "" : '<span class="tag">read-only on current plan</span>'}</h3><ul>${rows}</ul></div>`;
      }),
    );
    const canAdd = plan.maxBrands === null || brands.length < plan.maxBrands;
    res.send(
      page(
        "Dashboard",
        `<h1>${esc(w.name)}</h1>
        <p>Plan: <strong>${esc(plan.name)}</strong> · ${brands.length} of ${plan.maxBrands ?? "unlimited"} brands used · <a href="/billing">Change plan</a></p>
        ${req.query.upgraded ? '<p class="card">Thanks! Your plan is being updated.</p>' : ""}
        ${brandCards.join("") || '<p class="muted">No brands yet.</p>'}
        ${
          canAdd
            ? `<form method="post" action="/dashboard/brands" class="card"><input name="name" placeholder="Brand name" required> <button>Add brand</button></form>`
            : `<p class="card">You've used all brands on ${esc(plan.name)}. <a href="/billing">Upgrade</a> to add more.</p>`
        }`,
      ),
    );
  });

  app.post("/dashboard/brands", cookieAuth, async (req, res) => {
    try {
      await svc.createBrand(s, req.workspace!, String(req.body?.name ?? "").trim() || "New brand");
      res.redirect("/dashboard");
    } catch (e) {
      const msg = e instanceof PlanLimitError ? e.message : "Could not create brand";
      res.status(e instanceof PlanLimitError ? 402 : 400).send(page("Dashboard", `<p>${esc(msg)}</p><p><a href="/dashboard">Back</a></p>`));
    }
  });

  // WhatsApp: manual connect (phone number id + token). Swap for Meta Embedded Signup once you're a Tech Provider.
  app.get("/dashboard/brands/:brandId/whatsapp", cookieAuth, async (req, res) => {
    const brand = await svc.getBrandForWorkspace(s, req.workspace!, String(req.params.brandId)).catch(() => undefined);
    if (!brand) {
      res.status(404).send(page("Not found", "<p>Brand not found</p>"));
      return;
    }
    res.send(
      page(
        "Connect WhatsApp",
        `<h1>Connect WhatsApp to ${esc(brand.name)}</h1>
        <form method="post" class="card">
          <p><label>Phone number ID<br><input name="phoneNumberId" required></label></p>
          <p><label>Display name<br><input name="displayName" placeholder="+1 555 0100"></label></p>
          <p><label>System user access token<br><input name="token" size="60" required></label></p>
          <button>Connect</button>
        </form>`,
      ),
    );
  });

  app.post("/dashboard/brands/:brandId/whatsapp", cookieAuth, async (req, res) => {
    const brand = await svc.getBrandForWorkspace(s, req.workspace!, String(req.params.brandId)).catch(() => undefined);
    const phoneNumberId = String(req.body?.phoneNumberId ?? "").trim();
    const token = String(req.body?.token ?? "").trim();
    if (!brand || !phoneNumberId || !token) {
      res.status(400).send(page("Connect WhatsApp", "<p>Missing fields</p>"));
      return;
    }
    await svc.saveAccount(s, brand.id, "whatsapp", phoneNumberId, String(req.body?.displayName || phoneNumberId), { accessToken: token });
    res.redirect("/dashboard");
  });

  // ---------- OAuth ----------
  app.get("/oauth/:platform/start", cookieAuth, async (req, res) => {
    const platform = String(req.params.platform);
    if (!isPlatform(platform)) {
      res.status(404).send("Unknown platform");
      return;
    }
    const brand = await svc.getBrandForWorkspace(s, req.workspace!, String(req.query.brandId ?? "")).catch(() => undefined);
    if (!brand) {
      res.status(404).send(page("Not found", "<p>Brand not found</p>"));
      return;
    }
    res.redirect(svc.connectUrl(s, req.workspace!, brand, platform));
  });

  app.get("/oauth/:platform/callback", async (req, res) => {
    const platform = String(req.params.platform);
    if (!isPlatform(platform) || !adapters[platform].oauth) {
      res.status(404).send("Unknown platform");
      return;
    }
    if (req.query.error) {
      res.status(400).send(page("Not connected", `<p>${esc(req.query.error_description ?? req.query.error)}</p><p><a href="/dashboard">Back</a></p>`));
      return;
    }
    try {
      const accounts = await svc.completeOAuth(s, platform, String(req.query.code ?? ""), String(req.query.state ?? ""));
      res.send(
        page(
          "Connected",
          `<h1>Connected ${accounts.length} ${esc(platform)} account${accounts.length === 1 ? "" : "s"}</h1>
          <ul>${accounts.map((a) => `<li>${esc(a.displayName)}</li>`).join("")}</ul>
          <p>You can go back to Claude now. <a href="/dashboard">Dashboard</a></p>`,
        ),
      );
    } catch (e) {
      res.status(400).send(page("Not connected", `<p>${esc(e instanceof Error ? e.message : e)}</p><p><a href="/dashboard">Back</a></p>`));
    }
  });

  // ---------- billing ----------
  app.get("/billing", cookieAuth, (req, res) => {
    const w = req.workspace!;
    const cards = Object.values(PLANS)
      .map((p) => {
        const current = p.tier === w.tier;
        const action = current
          ? `<span class="tag">current plan</span>`
          : p.tier === "free"
            ? `<form method="post" action="/billing/portal"><button>Downgrade in billing portal</button></form>`
            : w.stripeSubscriptionId
              ? `<form method="post" action="/billing/portal"><button>Switch to ${esc(p.name)}</button></form>`
              : `<form method="post" action="/billing/checkout"><input type="hidden" name="tier" value="${p.tier}"><button>Upgrade to ${esc(p.name)}</button></form>`;
        return `<div class="card"><h3>${esc(p.name)}</h3><p><strong>$${p.priceCents / 100}</strong>/month</p>
          <p>${p.maxBrands === null ? "Unlimited brands" : `${p.maxBrands} brand${p.maxBrands === 1 ? "" : "s"}`} · ${p.maxSeats === null ? "unlimited" : p.maxSeats} seat${p.maxSeats === 1 ? "" : "s"}</p>${action}</div>`;
      })
      .join("");
    const grace = w.graceUntil && w.graceUntil > new Date() ? `<p class="card">Grace period until ${esc(w.graceUntil.toDateString())}. Brands over your plan's limit become read-only after that.</p>` : "";
    res.send(page("Billing", `<h1>Plans</h1>${grace}<div class="plans">${cards}</div>`));
  });

  app.post("/billing/checkout", cookieAuth, async (req, res) => {
    const tier = req.body?.tier;
    if (tier !== "pro" && tier !== "company") {
      res.status(400).send("Unknown plan");
      return;
    }
    if (!opts.stripe) {
      res.status(503).send(page("Billing", "<p>Billing is not configured (STRIPE_SECRET_KEY).</p>"));
      return;
    }
    res.redirect(303, await createCheckoutUrl(opts.stripe, s.config, req.workspace!, tier));
  });

  app.post("/billing/portal", cookieAuth, async (req, res) => {
    if (!opts.stripe) {
      res.status(503).send(page("Billing", "<p>Billing is not configured (STRIPE_SECRET_KEY).</p>"));
      return;
    }
    res.redirect(303, await createPortalUrl(opts.stripe, s.config, req.workspace!));
  });

  // ---------- webhooks ----------
  app.post("/webhooks/stripe", async (req, res) => {
    if (!opts.stripe || !s.config.stripe.webhookSecret || !req.rawBody) {
      res.status(503).end();
      return;
    }
    let event: Stripe.Event;
    try {
      event = opts.stripe.webhooks.constructEvent(req.rawBody, String(req.headers["stripe-signature"] ?? ""), s.config.stripe.webhookSecret);
    } catch {
      res.status(400).send("Bad signature");
      return;
    }
    await applyStripeEvent(s.store, s.config, event);
    res.json({ received: true });
  });

  app.get("/webhooks/meta", (req, res) => {
    if (req.query["hub.mode"] === "subscribe" && req.query["hub.verify_token"] === s.config.meta.webhookVerifyToken && s.config.meta.webhookVerifyToken) {
      res.send(String(req.query["hub.challenge"] ?? ""));
      return;
    }
    res.status(403).end();
  });

  app.post("/webhooks/meta", async (req, res) => {
    const secret = s.config.meta.appSecret;
    if (!secret || !req.rawBody || !verifyMetaSignature(req.rawBody, req.header("x-hub-signature-256"), secret)) {
      res.status(401).end();
      return;
    }
    await ingestMetaWebhook(s, req.body);
    res.sendStatus(200);
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error(err);
    res.status(500).json({ error: "Internal error" });
  });

  return app;
}
