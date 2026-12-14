import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { PLATFORMS, type Platform, type Workspace } from "../domain.js";
import { adapters } from "../platforms/index.js";
import { getCreatorInfo } from "../platforms/tiktok.js";
import { PLANS, planFor, writableBrandIds } from "../plans.js";
import * as svc from "../services/app-services.js";

const platformEnum = z.enum(PLATFORMS as [Platform, ...Platform[]]);
const platformsArg = z.array(platformEnum).optional().describe("Limit to these channels. Omit for all connected channels.");
const confirmedArg = z
  .boolean()
  .default(false)
  .describe("Must be true to actually send. Show the user the exact content first and only set this after they approve.");

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

const ok = (data: unknown): ToolResult => ({
  content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }],
});

async function run(fn: () => Promise<unknown>): Promise<ToolResult> {
  try {
    return ok(await fn());
  } catch (e) {
    return { content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }], isError: true };
  }
}

const notSent = (what: string, preview: unknown) => ({
  sent: false,
  message: `Not ${what} yet. Show the user this preview and call again with confirmed: true once they approve.`,
  preview,
});

/** Builds an MCP server bound to one workspace (resolved from the request's API key). */
export function buildMcpServer(s: svc.Services, workspaceId: string): McpServer {
  const server = new McpServer({ name: "social-media-planner", version: "0.1.0" });
  const ws = async (): Promise<Workspace> => {
    const w = await s.store.getWorkspace(workspaceId);
    if (!w) throw new Error("Workspace not found");
    return w;
  };

  server.registerTool(
    "get_plan",
    {
      title: "Get plan",
      description: "Show the workspace's plan, its limits, how many brands are used, and upgrade options.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    () =>
      run(async () => {
        const w = await ws();
        const brands = await s.store.listBrands(w.id);
        return {
          plan: planFor(w),
          brandsUsed: brands.length,
          graceUntil: w.graceUntil?.toISOString(),
          allPlans: Object.values(PLANS).map((p) => ({ tier: p.tier, name: p.name, priceUsdPerMonth: p.priceCents / 100, maxBrands: p.maxBrands ?? "unlimited" })),
          billingUrl: `${s.config.publicUrl}/billing`,
        };
      }),
  );

  server.registerTool(
    "list_brands",
    {
      title: "List brands",
      description: "List brands with their connected channel accounts (account ids are needed for replies) and whether each brand is writable on the current plan.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    () =>
      run(async () => {
        const w = await ws();
        const brands = await s.store.listBrands(w.id);
        const writable = writableBrandIds(w, brands);
        return Promise.all(
          brands.map(async (b) => ({
            id: b.id,
            name: b.name,
            voice: b.voice,
            writable: writable.has(b.id),
            accounts: (await s.store.listAccounts(b.id)).map((a) => ({
              id: a.id,
              platform: a.platform,
              name: a.displayName,
              can: adapters[a.platform].capabilities,
            })),
          })),
        );
      }),
  );

  server.registerTool(
    "create_brand",
    {
      title: "Create brand",
      description: "Create a brand (one business identity with up to one account per channel). Limited by plan: Free 1, Pro 5, Company unlimited.",
      inputSchema: { name: z.string().min(1), voice: z.string().optional().describe("Notes on tone and style for replies and captions") },
    },
    ({ name, voice }) => run(async () => svc.createBrand(s, await ws(), name, voice)),
  );

  server.registerTool(
    "update_brand_voice",
    {
      title: "Update brand voice",
      description: "Save notes on a brand's tone of voice, used when drafting captions and replies.",
      inputSchema: { brandId: z.string(), voice: z.string() },
    },
    ({ brandId, voice }) =>
      run(async () => {
        const brand = await svc.getBrandForWorkspace(s, await ws(), brandId);
        await s.store.updateBrand(brand.id, { voice });
        return { ok: true };
      }),
  );

  server.registerTool(
    "connect_account",
    {
      title: "Connect a channel",
      description: "Get a link the user opens in their browser to connect Instagram, Facebook, YouTube, TikTok or WhatsApp to a brand.",
      inputSchema: { brandId: z.string(), platform: platformEnum },
      annotations: { readOnlyHint: true },
    },
    ({ brandId, platform }) =>
      run(async () => {
        const w = await ws();
        const brand = await svc.getBrandForWorkspace(s, w, brandId);
        return { url: svc.connectUrl(s, w, brand, platform), note: "Ask the user to open this link and approve access." };
      }),
  );

  server.registerTool(
    "tiktok_creator_info",
    {
      title: "TikTok posting options",
      description:
        "Before any TikTok post, call this and show the user the creator nickname and privacy options so they can pick one (TikTok requires this). Pass their choice as privacyLevel.",
      inputSchema: { accountId: z.string() },
      annotations: { readOnlyHint: true },
    },
    ({ accountId }) =>
      run(async () => {
        const { account } = await svc.getAccountForWorkspace(s, await ws(), accountId);
        if (account.platform !== "tiktok") throw new Error("Not a TikTok account");
        const ctx = await svc.contextFor(s, account);
        return getCreatorInfo(ctx.token, s.fetch);
      }),
  );

  server.registerTool(
    "create_post",
    {
      title: "Publish or schedule a post",
      description:
        "Publish now or schedule a post to one or more channels of a brand. Instagram needs media; YouTube and TikTok need a video. Call with confirmed: false first to get a preview.",
      inputSchema: {
        brandId: z.string(),
        platforms: platformsArg,
        text: z.string().describe("Caption or post text"),
        title: z.string().optional().describe("Video title (YouTube)"),
        mediaUrl: z.string().url().optional().describe("Public URL of the image or video"),
        mediaType: z.enum(["text", "image", "video", "reel", "story"]).default("text"),
        privacyLevel: z.string().optional().describe("TikTok only: one of the options from tiktok_creator_info"),
        scheduleAt: z.string().datetime({ offset: true }).optional().describe("ISO 8601 time with offset. Omit to publish now."),
        confirmed: confirmedArg,
      },
      annotations: { destructiveHint: false, openWorldHint: true },
    },
    (args) =>
      run(async () => {
        if (!args.confirmed) return notSent(args.scheduleAt ? "scheduled" : "published", args);
        const posts = await svc.createPosts(s, await ws(), {
          ...args,
          scheduledAt: args.scheduleAt ? new Date(args.scheduleAt) : undefined,
        });
        return posts.map((p) => ({ id: p.id, accountId: p.accountId, status: p.status, externalId: p.externalId, error: p.error, scheduledAt: p.scheduledAt }));
      }),
  );

  server.registerTool(
    "list_posts",
    {
      title: "List posts",
      description: "List a brand's scheduled, published and failed posts.",
      inputSchema: { brandId: z.string(), status: z.enum(["scheduled", "published", "failed", "publishing", "draft"]).optional() },
      annotations: { readOnlyHint: true },
    },
    ({ brandId, status }) =>
      run(async () => {
        const brand = await svc.getBrandForWorkspace(s, await ws(), brandId);
        return s.store.listPosts(brand.id, status ? { status } : undefined);
      }),
  );

  server.registerTool(
    "cancel_scheduled_post",
    {
      title: "Cancel a scheduled post",
      description: "Cancel a post that has not been published yet (it becomes a draft).",
      inputSchema: { postId: z.string() },
    },
    ({ postId }) =>
      run(async () => {
        const post = await s.store.getPost(postId);
        if (!post) throw new Error("Post not found");
        await svc.getBrandForWorkspace(s, await ws(), post.brandId);
        if (post.status !== "scheduled") throw new Error(`Post is ${post.status}, not scheduled`);
        await s.store.updatePost(post.id, { status: "draft" });
        return { ok: true };
      }),
  );

  server.registerTool(
    "get_analytics",
    {
      title: "Get analytics",
      description: "Get reach, views, engagement and follower numbers per channel for a brand.",
      inputSchema: { brandId: z.string(), days: z.number().int().min(1).max(365).default(7), platforms: platformsArg },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ brandId, days, platforms }) => run(async () => svc.getAnalytics(s, await ws(), brandId, days, platforms)),
  );

  server.registerTool(
    "list_inbox",
    {
      title: "List DMs",
      description:
        "List recent direct-message conversations across Instagram, Facebook Messenger and WhatsApp for a brand. Replies are only allowed within 24 hours of the customer's last message.",
      inputSchema: { brandId: z.string(), platforms: platformsArg, limit: z.number().int().min(1).max(50).default(10) },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ brandId, platforms, limit }) => run(async () => svc.listInbox(s, await ws(), brandId, platforms, limit)),
  );

  server.registerTool(
    "send_message",
    {
      title: "Send a DM reply",
      description: "Reply to a conversation from list_inbox. Use the conversation's recipientId and the accountId. Call with confirmed: false first.",
      inputSchema: { accountId: z.string(), recipientId: z.string(), text: z.string().min(1), confirmed: confirmedArg },
      annotations: { destructiveHint: false, openWorldHint: true },
    },
    ({ accountId, recipientId, text, confirmed }) =>
      run(async () => {
        if (!confirmed) return notSent("sent", { accountId, recipientId, text });
        return svc.sendMessage(s, await ws(), accountId, recipientId, text);
      }),
  );

  server.registerTool(
    "list_comments",
    {
      title: "List comments",
      description: "List recent comments on a brand's posts across Instagram, Facebook and YouTube.",
      inputSchema: { brandId: z.string(), platforms: platformsArg, limit: z.number().int().min(1).max(100).default(20) },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ brandId, platforms, limit }) => run(async () => svc.listComments(s, await ws(), brandId, platforms, limit)),
  );

  server.registerTool(
    "reply_to_comment",
    {
      title: "Reply to a comment",
      description: "Post a public reply to a comment from list_comments. Call with confirmed: false first.",
      inputSchema: { accountId: z.string(), commentId: z.string(), text: z.string().min(1), confirmed: confirmedArg },
      annotations: { destructiveHint: false, openWorldHint: true },
    },
    ({ accountId, commentId, text, confirmed }) =>
      run(async () => {
        if (!confirmed) return notSent("posted", { accountId, commentId, text });
        return svc.replyToComment(s, await ws(), accountId, commentId, text);
      }),
  );

  return server;
}
