import { createHash, randomBytes } from "node:crypto";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/http/app.js";
import * as svc from "../src/services/app-services.js";
import { testServices } from "./helpers.js";

const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const MCP = "https://app.example.com/mcp";
const MCP_HEADERS = { accept: "application/json, text/event-stream", "content-type": "application/json" };

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

const hidden = (html: string, name: string) => html.match(new RegExp(`name="${name}" value="([^"]+)"`))?.[1]?.replace(/&amp;/g, "&");

async function register(app: ReturnType<typeof createApp>) {
  const res = await request(app)
    .post("/register")
    .send({ client_name: "Claude", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"] });
  expect(res.status).toBe(201);
  return res.body.client_id as string;
}

/** Runs /authorize → consent (sign up) → allow, and returns the code and the browser cookie. */
async function authorize(app: ReturnType<typeof createApp>, clientId: string, challenge: string, opts: { resource?: string } = {}) {
  const auth = await request(app).get("/authorize").query({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "xyz",
    scope: "social",
    resource: opts.resource ?? MCP,
  });
  expect(auth.status).toBe(302);
  const consentUrl = new URL(auth.headers.location!);
  if (consentUrl.pathname !== "/oauth/consent") return { redirect: consentUrl };
  const signed = consentUrl.searchParams.get("request")!;

  const consent = await request(app).get("/oauth/consent").query({ request: signed });
  expect(consent.text).toContain("Connect Claude to Social Media Planner");

  const session = await request(app).post("/oauth/consent/session").type("form").send({ request: signed, mode: "signup", name: "Acme" });
  expect(session.text).toContain("Allow Claude to use Acme?");
  const cookie = session.headers["set-cookie"] as unknown as string[];
  const csrf = hidden(session.text, "csrf")!;

  const allow = await request(app).post("/oauth/consent").set("cookie", cookie).type("form").send({ request: signed, csrf, decision: "allow" });
  expect(allow.status).toBe(302);
  return { redirect: new URL(allow.headers.location!), cookie, signed, csrf };
}

describe("OAuth sign-in for the MCP connector", () => {
  it("advertises discovery metadata and asks for auth on /mcp", async () => {
    const app = createApp(testServices());
    const prm = await request(app).get("/.well-known/oauth-protected-resource/mcp");
    expect(prm.body).toMatchObject({ resource: MCP, authorization_servers: ["https://app.example.com/"] });
    const as = await request(app).get("/.well-known/oauth-authorization-server");
    expect(as.body).toMatchObject({ registration_endpoint: "https://app.example.com/register", code_challenge_methods_supported: ["S256"] });

    const res = await request(app).post("/mcp").set(MCP_HEADERS).send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(res.status).toBe(401);
    expect(res.headers["www-authenticate"]).toContain("/.well-known/oauth-protected-resource/mcp");
  });

  it("completes the full flow: register, consent, token, MCP call, refresh, revoke", async () => {
    const s = testServices();
    const app = createApp(s);
    const clientId = await register(app);
    const { verifier, challenge } = pkce();

    const { redirect } = await authorize(app, clientId, challenge);
    expect(redirect.origin + redirect.pathname).toBe(REDIRECT);
    expect(redirect.searchParams.get("state")).toBe("xyz");
    const code = redirect.searchParams.get("code")!;

    const badVerifier = await request(app).post("/token").type("form").send({ grant_type: "authorization_code", client_id: clientId, code, code_verifier: "wrong", redirect_uri: REDIRECT });
    expect(badVerifier.status).toBe(400);

    const tok = await request(app).post("/token").type("form").send({ grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier, redirect_uri: REDIRECT, resource: MCP });
    expect(tok.status).toBe(200);
    expect(tok.body).toMatchObject({ token_type: "bearer", expires_in: 3600, scope: "social" });

    const reuse = await request(app).post("/token").type("form").send({ grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier, redirect_uri: REDIRECT });
    expect(reuse.status).toBe(400);

    const mcp = await request(app)
      .post("/mcp")
      .set(MCP_HEADERS)
      .set("authorization", `Bearer ${tok.body.access_token}`)
      .send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "create_brand", arguments: { name: "Acme" } } });
    expect(mcp.status).toBe(200);
    expect(mcp.body.result.isError).toBeFalsy();
    const ws = [...s.store.workspaces.values()].find((w) => w.name === "Acme")!;
    expect(await s.store.listBrands(ws.id)).toHaveLength(1);

    const refreshed = await request(app).post("/token").type("form").send({ grant_type: "refresh_token", client_id: clientId, refresh_token: tok.body.refresh_token });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.access_token).not.toBe(tok.body.access_token);
    const replay = await request(app).post("/token").type("form").send({ grant_type: "refresh_token", client_id: clientId, refresh_token: tok.body.refresh_token });
    expect(replay.status).toBe(400);

    const revoke = await request(app).post("/revoke").type("form").send({ client_id: clientId, token: refreshed.body.access_token });
    expect(revoke.status).toBe(200);
    const after = await request(app).post("/mcp").set(MCP_HEADERS).set("authorization", `Bearer ${refreshed.body.access_token}`).send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(after.status).toBe(401);
  });

  it("logs in an existing workspace with its API key", async () => {
    const s = testServices();
    const app = createApp(s);
    const { apiKey, workspace } = await svc.signUp(s, "Existing Co");
    const clientId = await register(app);
    const auth = await request(app).get("/authorize").query({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: pkce().challenge, code_challenge_method: "S256" });
    const signed = new URL(auth.headers.location!).searchParams.get("request")!;
    const bad = await request(app).post("/oauth/consent/session").type("form").send({ request: signed, mode: "login", key: "smp_nope" });
    expect(bad.status).toBe(401);
    const ok = await request(app).post("/oauth/consent/session").type("form").send({ request: signed, mode: "login", key: apiKey });
    expect(ok.text).toContain(`Allow Claude to use ${workspace.name}?`);
  });

  it("refuses a forged consent post, a tampered request, and another resource", async () => {
    const s = testServices();
    const app = createApp(s);
    const clientId = await register(app);
    const { challenge } = pkce();

    const wrongResource = await authorize(app, clientId, challenge, { resource: "https://evil.example.com/mcp" });
    expect(wrongResource.redirect.searchParams.get("error")).toBe("invalid_target");

    const auth = await request(app).get("/authorize").query({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256" });
    const signed = new URL(auth.headers.location!).searchParams.get("request")!;
    const session = await request(app).post("/oauth/consent/session").type("form").send({ request: signed, mode: "signup", name: "Victim" });
    const cookie = session.headers["set-cookie"] as unknown as string[];

    const noCsrf = await request(app).post("/oauth/consent").set("cookie", cookie).type("form").send({ request: signed, csrf: "forged", decision: "allow" });
    expect(noCsrf.status).toBe(403);

    const tampered = await request(app).get("/oauth/consent").query({ request: signed.replace(/^./, (c) => (c === "e" ? "f" : "e")) });
    expect(tampered.status).toBe(400);

    const deny = await request(app).post("/oauth/consent").set("cookie", cookie).type("form").send({ request: signed, csrf: hidden(session.text, "csrf"), decision: "deny" });
    expect(new URL(deny.headers.location!).searchParams.get("error")).toBe("access_denied");
    expect(s.store.oauthCodes.size).toBe(0);
  });

  it("still accepts API keys on /mcp", async () => {
    const s = testServices();
    const app = createApp(s);
    const { apiKey } = await svc.signUp(s, "Acme");
    const res = await request(app).post("/mcp").set(MCP_HEADERS).set("authorization", `Bearer ${apiKey}`).send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(res.status).toBe(200);
  });
});
