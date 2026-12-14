import { describe, expect, it } from "vitest";
import type { ConnectedAccount } from "../src/domain.js";
import { adapters, UnsupportedError } from "../src/platforms/index.js";
import { mockFetch, testServices } from "./helpers.js";

const account = (platform: ConnectedAccount["platform"], externalId: string): ConnectedAccount => ({
  id: "acct_1",
  brandId: "br_1",
  platform,
  externalId,
  displayName: "x",
  accessTokenEnc: "",
  createdAt: new Date(),
});

describe("platform adapters", () => {
  it("Instagram publishes an image in two steps", async () => {
    const { fetch, calls } = mockFetch([
      { match: (u) => u.pathname.endsWith("/178/media"), reply: { id: "container_1" } },
      { match: (u) => u.pathname.endsWith("/178/media_publish"), reply: { id: "media_9" } },
    ]);
    const s = testServices(fetch);
    const r = await adapters.instagram.publish(
      { config: s.config, account: account("instagram", "178"), token: "t", fetch },
      { text: "Hi", mediaUrl: "https://cdn.example.com/a.jpg", mediaType: "image" },
    );
    expect(r.externalId).toBe("media_9");
    expect(String(calls[0]!.init?.body)).toContain("image_url=");
    expect(String(calls[1]!.init?.body)).toBe("creation_id=container_1");
  });

  it("TikTok rejects a privacy level the creator can't use", async () => {
    const { fetch } = mockFetch([
      {
        match: (u) => u.pathname.includes("creator_info"),
        reply: { data: { creator_nickname: "a", privacy_level_options: ["SELF_ONLY"], comment_disabled: false, duet_disabled: false, stitch_disabled: false, max_video_post_duration_sec: 600 }, error: { code: "ok" } },
      },
    ]);
    const s = testServices(fetch);
    await expect(
      adapters.tiktok.publish(
        { config: s.config, account: account("tiktok", "open_1"), token: "t", fetch },
        { text: "Hi", mediaUrl: "https://cdn.example.com/v.mp4", mediaType: "video", privacyLevel: "PUBLIC_TO_EVERYONE" },
      ),
    ).rejects.toThrow(/not allowed/);
  });

  it("TikTok surfaces API errors returned with HTTP 200", async () => {
    const { fetch } = mockFetch([{ match: () => true, reply: { data: {}, error: { code: "access_token_invalid", message: "Token expired" } } }]);
    const s = testServices(fetch);
    await expect(adapters.tiktok.getAnalytics({ config: s.config, account: account("tiktok", "o"), token: "t", fetch }, { since: new Date(), until: new Date() })).rejects.toThrow(
      "Token expired",
    );
  });

  it("WhatsApp sends a text reply", async () => {
    const { fetch, calls } = mockFetch([{ match: (u) => u.pathname.endsWith("/555/messages"), reply: { messages: [{ id: "wamid.1" }] } }]);
    const s = testServices(fetch);
    const r = await adapters.whatsapp.sendMessage({ config: s.config, account: account("whatsapp", "555"), token: "t", fetch }, "15551234567", "Hello");
    expect(r.id).toBe("wamid.1");
    expect(JSON.parse(String(calls[0]!.init?.body))).toMatchObject({ messaging_product: "whatsapp", to: "15551234567", text: { body: "Hello" } });
  });

  it("YouTube and TikTok report DMs as unsupported", async () => {
    const s = testServices();
    const ctx = { config: s.config, account: account("youtube", "UC1"), token: "t" };
    await expect(adapters.youtube.listConversations(ctx, { limit: 1 })).rejects.toBeInstanceOf(UnsupportedError);
    await expect(adapters.tiktok.sendMessage(ctx, "x", "y")).rejects.toBeInstanceOf(UnsupportedError);
  });
});
