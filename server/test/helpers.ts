import { randomBytes } from "node:crypto";
import { loadConfig } from "../src/config.js";
import type { Services } from "../src/services/app-services.js";
import { MemoryStore } from "../src/store/memory.js";

export function testServices(fetchImpl?: typeof fetch): Services & { store: MemoryStore } {
  const config = loadConfig({
    TOKEN_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    PUBLIC_URL: "https://app.example.com",
    STRIPE_PRICE_PRO: "price_pro",
    STRIPE_PRICE_COMPANY: "price_company",
    META_APP_SECRET: "meta_secret",
    META_WEBHOOK_VERIFY_TOKEN: "verify_me",
    INSTAGRAM_APP_ID: "ig_app",
    INSTAGRAM_APP_SECRET: "ig_secret",
  });
  return { store: new MemoryStore(), config, fetch: fetchImpl };
}

type Route = { match: (url: URL, init?: RequestInit) => boolean; reply: unknown | ((url: URL, init?: RequestInit) => unknown) };

/** A fetch stub that answers JSON by URL and records calls. */
export function mockFetch(routes: Route[]) {
  const calls: { url: URL; init?: RequestInit }[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    calls.push({ url, init });
    const route = routes.find((r) => r.match(url, init));
    if (!route) return new Response(JSON.stringify({ error: { message: `no route for ${url}` } }), { status: 404 });
    const body = typeof route.reply === "function" ? (route.reply as Function)(url, init) : route.reply;
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetch: f, calls };
}
