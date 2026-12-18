import { createHmac } from "node:crypto";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/http/app.js";
import * as svc from "../src/services/app-services.js";
import { testServices } from "./helpers.js";

const MCP_HEADERS = { accept: "application/json, text/event-stream", "content-type": "application/json" };

async function mcpCall(app: ReturnType<typeof createApp>, key: string, name: string, args: object) {
  const res = await request(app)
    .post("/mcp")
    .set(MCP_HEADERS)
    .set("authorization", `Bearer ${key}`)
    .send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  expect(res.status).toBe(200);
  return res.body.result as { content: { text: string }[]; isError?: boolean };
}

describe("HTTP app", () => {
  it("rejects MCP calls without an API key", async () => {
    const app = createApp(testServices());
    const res = await request(app).post("/mcp").set(MCP_HEADERS).send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(res.status).toBe(401);
  });

  it("lists tools and enforces the Free brand limit over MCP", async () => {
    const s = testServices();
    const app = createApp(s);
    const { apiKey } = await svc.signUp(s, "Acme");

    const list = await request(app)
      .post("/mcp")
      .set(MCP_HEADERS)
      .set("authorization", `Bearer ${apiKey}`)
      .send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const names = list.body.result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual(expect.arrayContaining(["create_post", "list_inbox", "send_message", "get_analytics", "connect_account"]));

    const first = await mcpCall(app, apiKey, "create_brand", { name: "One" });
    expect(first.isError).toBeFalsy();
    const second = await mcpCall(app, apiKey, "create_brand", { name: "Two" });
    expect(second.isError).toBe(true);
    expect(second.content[0]!.text).toMatch(/Free plan includes 1 brand.*\/billing/);
  });

  it("returns a preview instead of posting when not confirmed", async () => {
    const s = testServices();
    const app = createApp(s);
    const { apiKey, workspace } = await svc.signUp(s, "Acme");
    const brand = await svc.createBrand(s, workspace, "Acme");
    const r = await mcpCall(app, apiKey, "create_post", { brandId: brand.id, text: "Hello", mediaType: "text" });
    expect(JSON.parse(r.content[0]!.text)).toMatchObject({ sent: false });
    expect(s.store.posts.size).toBe(0);
  });

  it("verifies Meta webhooks and stores inbound WhatsApp messages", async () => {
    const s = testServices();
    const app = createApp(s);
    const { workspace } = await svc.signUp(s, "Acme");
    const brand = await svc.createBrand(s, workspace, "Acme");
    await svc.saveAccount(s, brand.id, "whatsapp", "555", "+1 555", { accessToken: "t" });

    const challenge = await request(app).get("/webhooks/meta").query({ "hub.mode": "subscribe", "hub.verify_token": "verify_me", "hub.challenge": "42" });
    expect(challenge.text).toBe("42");

    const body = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              value: {
                metadata: { phone_number_id: "555" },
                contacts: [{ wa_id: "1999", profile: { name: "Sam" } }],
                messages: [{ id: "wamid.A", from: "1999", timestamp: "1765670400", type: "text", text: { body: "Do you ship to Canada?" } }],
              },
            },
          ],
        },
      ],
    });
    const sig = `sha256=${createHmac("sha256", "meta_secret").update(body).digest("hex")}`;

    const bad = await request(app).post("/webhooks/meta").set("content-type", "application/json").set("x-hub-signature-256", "sha256=00").send(body);
    expect(bad.status).toBe(401);

    const good = await request(app).post("/webhooks/meta").set("content-type", "application/json").set("x-hub-signature-256", sig).send(body);
    expect(good.status).toBe(200);

    const inbox = await svc.listInbox(s, workspace, brand.id);
    expect(inbox[0]!.conversations[0]).toMatchObject({ participant: "Sam", recipientId: "1999" });
    expect(inbox[0]!.conversations[0]!.messages[0]!.text).toBe("Do you ship to Canada?");
  });

  it("serves signup and gates the dashboard", async () => {
    const app = createApp(testServices());
    expect((await request(app).get("/dashboard")).status).toBe(302);
    const signup = await request(app).post("/signup").type("form").send({ name: "Acme" });
    expect(signup.text).toContain("lixa_");
    const cookie = signup.headers["set-cookie"];
    const dash = await request(app).get("/dashboard").set("cookie", cookie);
    expect(dash.text).toContain("0 of 1 brands used");
  });

  it("says a platform is not available yet when its app credentials are missing", async () => {
    const app = createApp(testServices()); // Instagram configured, Facebook (META_APP_ID) not
    const signup = await request(app).post("/signup").type("form").send({ name: "Acme" });
    const cookie = signup.headers["set-cookie"];
    await request(app).post("/dashboard/brands").set("cookie", cookie).type("form").send({ name: "Acme" });
    const dash = await request(app).get("/dashboard").set("cookie", cookie);
    const brandId = /brandId=([^"&]+)/.exec(dash.text)![1];
    expect(dash.text).toContain("coming soon");

    const fb = await request(app).get(`/oauth/facebook/start?brandId=${brandId}`).set("cookie", cookie);
    expect(fb.status).toBe(503);
    expect(fb.text).toContain("Facebook connections aren");

    const ig = await request(app).get(`/oauth/instagram/start?brandId=${brandId}`).set("cookie", cookie);
    expect(ig.status).toBe(302);
    expect(ig.headers.location).toContain("client_id=ig_app");
  });
});

describe("cron endpoint", () => {
  it("requires the cron secret", async () => {
    const s = testServices();
    s.config.cronSecret = "cron_secret";
    const app = createApp(s);
    expect((await request(app).get("/cron/scheduler")).status).toBe(401);
    const ok = await request(app).get("/cron/scheduler").set("authorization", "Bearer cron_secret");
    expect(ok.body).toEqual({ published: 0 });
  });
});
