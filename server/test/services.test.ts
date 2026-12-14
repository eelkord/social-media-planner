import { describe, expect, it } from "vitest";
import { decrypt } from "../src/crypto.js";
import { PlanLimitError } from "../src/plans.js";
import * as svc from "../src/services/app-services.js";
import { ReadOnlyBrandError } from "../src/services/errors.js";
import { mockFetch, testServices } from "./helpers.js";

describe("services", () => {
  it("signs up on Free and resolves the API key", async () => {
    const s = testServices();
    const { workspace, apiKey } = await svc.signUp(s, "Acme");
    expect(workspace.tier).toBe("free");
    expect((await svc.workspaceForApiKey(s, apiKey))?.id).toBe(workspace.id);
    expect(await svc.workspaceForApiKey(s, "smp_wrong")).toBeUndefined();
  });

  it("blocks a second brand on Free and allows five on Pro", async () => {
    const s = testServices();
    const { workspace } = await svc.signUp(s, "Acme");
    await svc.createBrand(s, workspace, "One");
    await expect(svc.createBrand(s, workspace, "Two")).rejects.toBeInstanceOf(PlanLimitError);

    await s.store.updateWorkspace(workspace.id, { tier: "pro" });
    const pro = (await s.store.getWorkspace(workspace.id))!;
    for (let i = 2; i <= 5; i++) await svc.createBrand(s, pro, `B${i}`);
    await expect(svc.createBrand(s, pro, "Six")).rejects.toThrow(/Pro plan includes 5 brands/);
  });

  it("round-trips OAuth state and rejects tampering", () => {
    const s = testServices();
    const state = svc.makeState(s, "ws_1", "br_1", "youtube");
    expect(svc.readState(s, state)).toMatchObject({ w: "ws_1", b: "br_1", p: "youtube" });
    expect(() => svc.readState(s, state.replace(/.$/, (c) => (c === "A" ? "B" : "A")))).toThrow();
  });

  it("completes Instagram OAuth and stores encrypted tokens", async () => {
    const { fetch, calls } = mockFetch([
      { match: (u) => u.hostname === "api.instagram.com", reply: { access_token: "short", user_id: "1" } },
      { match: (u) => u.pathname === "/access_token", reply: { access_token: "long_token", expires_in: 5_184_000 } },
      { match: (u) => u.pathname.endsWith("/me"), reply: { user_id: "17841", username: "acme" } },
    ]);
    const s = testServices(fetch);
    const { workspace } = await svc.signUp(s, "Acme");
    const brand = await svc.createBrand(s, workspace, "Acme");
    const url = new URL(svc.connectUrl(s, workspace, brand, "instagram"));
    expect(url.hostname).toBe("www.instagram.com");

    const [account] = await svc.completeOAuth(s, "instagram", "code123", url.searchParams.get("state")!);
    expect(account).toMatchObject({ platform: "instagram", externalId: "17841", displayName: "@acme" });
    expect(account!.accessTokenEnc).not.toContain("long_token");
    expect(decrypt(account!.accessTokenEnc, s.config.tokenEncryptionKey)).toBe("long_token");
    expect(calls).toHaveLength(3);
  });

  it("publishes a Facebook text post now and schedules another", async () => {
    const { fetch } = mockFetch([{ match: (u) => u.pathname.endsWith("/feed"), reply: { id: "page_1_post_9" } }]);
    const s = testServices(fetch);
    const { workspace } = await svc.signUp(s, "Acme");
    const brand = await svc.createBrand(s, workspace, "Acme");
    await svc.saveAccount(s, brand.id, "facebook", "page_1", "Acme Page", { accessToken: "page_token" });

    const [now] = await svc.createPosts(s, workspace, { brandId: brand.id, text: "Hello", mediaType: "text" });
    expect(now).toMatchObject({ status: "published", externalId: "page_1_post_9" });

    const at = new Date(Date.now() + 3_600_000);
    const [later] = await svc.createPosts(s, workspace, { brandId: brand.id, text: "Later", mediaType: "text", scheduledAt: at });
    expect(later!.status).toBe("scheduled");
    expect(await svc.runScheduler(s, new Date())).toBe(0);
    expect(await svc.runScheduler(s, new Date(at.getTime() + 1000))).toBe(1);
    expect((await s.store.getPost(later!.id))!.status).toBe("published");
  });

  it("caps Free at 30 scheduled posts a month", async () => {
    const s = testServices();
    const { workspace } = await svc.signUp(s, "Acme");
    const brand = await svc.createBrand(s, workspace, "Acme");
    await svc.saveAccount(s, brand.id, "facebook", "page_1", "Acme Page", { accessToken: "t" });
    const at = new Date(Date.now() + 3_600_000);
    for (let i = 0; i < 30; i++) await svc.createPosts(s, workspace, { brandId: brand.id, text: `p${i}`, mediaType: "text", scheduledAt: at });
    await expect(svc.createPosts(s, workspace, { brandId: brand.id, text: "31", mediaType: "text", scheduledAt: at })).rejects.toBeInstanceOf(PlanLimitError);
  });

  it("makes over-limit brands read-only after a downgrade", async () => {
    const s = testServices();
    const { workspace } = await svc.signUp(s, "Acme");
    await s.store.updateWorkspace(workspace.id, { tier: "pro" });
    const pro = (await s.store.getWorkspace(workspace.id))!;
    await svc.createBrand(s, pro, "First");
    const second = await svc.createBrand(s, pro, "Second");
    await svc.saveAccount(s, second.id, "facebook", "page_2", "Second Page", { accessToken: "t" });

    await s.store.updateWorkspace(workspace.id, { tier: "free", graceUntil: new Date(Date.now() - 1) });
    const free = (await s.store.getWorkspace(workspace.id))!;
    await expect(svc.createPosts(s, free, { brandId: second.id, text: "x", mediaType: "text" })).rejects.toBeInstanceOf(ReadOnlyBrandError);
  });

  it("hides other workspaces' brands", async () => {
    const s = testServices();
    const a = await svc.signUp(s, "A");
    const b = await svc.signUp(s, "B");
    const brand = await svc.createBrand(s, a.workspace, "A brand");
    await expect(svc.getBrandForWorkspace(s, b.workspace, brand.id)).rejects.toThrow(/not found/);
  });
});
