import { describe, expect, it } from "vitest";
import * as svc from "../src/services/app-services.js";
import { PostgresStore } from "../src/store/postgres.js";
import { mockFetch, testServices } from "./helpers.js";

// Runs only when TEST_DATABASE_URL points at a disposable Postgres database.
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("PostgresStore", () => {
  it("supports the signup → brand → account → scheduled post flow", async () => {
    const store = await PostgresStore.connect(url!);
    const { fetch } = mockFetch([{ match: (u) => u.pathname.endsWith("/feed"), reply: { id: "p_1" } }]);
    const s = { ...testServices(fetch), store };

    const { workspace, apiKey } = await svc.signUp(s, "Acme");
    expect((await svc.workspaceForApiKey(s, apiKey))?.tier).toBe("free");
    const brand = await svc.createBrand(s, workspace, "Acme");
    const a1 = await svc.saveAccount(s, brand.id, "facebook", "page_1", "Page", { accessToken: "t1" });
    const a2 = await svc.saveAccount(s, brand.id, "facebook", "page_1", "Page renamed", { accessToken: "t2" });
    expect(a2.id).toBe(a1.id);
    expect((await store.listAccounts(brand.id))[0]!.displayName).toBe("Page renamed");

    const at = new Date(Date.now() - 1000);
    const [post] = await svc.createPosts(s, workspace, { brandId: brand.id, text: "Hi", mediaType: "text", scheduledAt: at });
    expect(await store.countScheduledSince(workspace.id, new Date(0))).toBe(1);
    expect(await svc.runScheduler(s)).toBe(1);
    expect((await store.getPost(post!.id))?.status).toBe("published");

    await store.updateWorkspace(workspace.id, { tier: "pro", graceUntil: new Date(), stripeCustomerId: `cus_${workspace.id}` });
    await store.updateWorkspace(workspace.id, { graceUntil: undefined });
    const w = await store.getWorkspaceByStripeCustomer(`cus_${workspace.id}`);
    expect(w).toMatchObject({ tier: "pro" });
    expect(w?.graceUntil).toBeUndefined();

    await store.addInboundMessage({ id: `m_${workspace.id}`, accountId: a1.id, conversationId: "c", from: "1999", text: "hey", receivedAt: new Date() });
    expect((await store.listInboundMessages(a1.id, 5))[0]).toMatchObject({ from: "1999", text: "hey" });

    // OAuth store
    const clientId = `client_${workspace.id}`;
    await store.createOAuthClient({ clientId, info: { client_id: clientId, redirect_uris: ["https://claude.ai/cb"] }, createdAt: new Date() });
    expect((await store.getOAuthClient(clientId))?.info).toMatchObject({ redirect_uris: ["https://claude.ai/cb"] });
    const code = { codeHash: `h_${workspace.id}`, clientId, workspaceId: workspace.id, codeChallenge: "c", redirectUri: "https://claude.ai/cb", scopes: ["social"], resource: "https://app.example.com/mcp", expiresAt: new Date(Date.now() + 60_000) };
    await store.createOAuthCode(code);
    expect((await store.getOAuthCode(code.codeHash))?.scopes).toEqual(["social"]);
    expect((await store.takeOAuthCode(code.codeHash))?.workspaceId).toBe(workspace.id);
    expect(await store.takeOAuthCode(code.codeHash)).toBeUndefined();
    const tokenHash = `t_${workspace.id}`;
    await store.createOAuthToken({ tokenHash, kind: "access", clientId, workspaceId: workspace.id, scopes: ["social"], resource: code.resource, expiresAt: new Date(Date.now() + 60_000), revoked: false, createdAt: new Date() });
    expect(await store.getOAuthToken(tokenHash)).toMatchObject({ kind: "access", revoked: false, scopes: ["social"] });
    await store.revokeOAuthToken(tokenHash);
    expect((await store.getOAuthToken(tokenHash))?.revoked).toBe(true);
  });
});
