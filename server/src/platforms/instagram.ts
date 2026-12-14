import { api } from "./http.js";
import { graph, sleep, toConversations } from "./meta-common.js";
import type { AdapterContext, Comment, PlatformAdapter, TokenSet } from "./types.js";

/**
 * Instagram API with Instagram Login (graph.instagram.com). Needs an Instagram professional
 * (Business or Creator) account; no Facebook Page required. Serving customers needs Advanced
 * Access via Meta App Review plus Business Verification.
 */
const SCOPES = [
  "instagram_business_basic",
  "instagram_business_content_publish",
  "instagram_business_manage_comments",
  "instagram_business_manage_messages",
];

const base = (ctx: { config: { meta: { graphVersion: string } } }) => graph(ctx.config.meta.graphVersion, "graph.instagram.com");

export const instagram: PlatformAdapter = {
  platform: "instagram",
  capabilities: { publish: true, analytics: true, comments: true, messages: true },

  oauth: {
    authorizeUrl(config, redirectUri, state) {
      const u = new URL("https://www.instagram.com/oauth/authorize");
      u.search = new URLSearchParams({
        client_id: config.instagram.appId ?? "",
        redirect_uri: redirectUri,
        response_type: "code",
        scope: SCOPES.join(","),
        state,
      }).toString();
      return u.toString();
    },
    async exchange(config, code, redirectUri, f): Promise<TokenSet> {
      const short = await api<{ access_token: string }>("https://api.instagram.com/oauth/access_token", {
        fetch: f,
        form: {
          client_id: config.instagram.appId ?? "",
          client_secret: config.instagram.appSecret ?? "",
          grant_type: "authorization_code",
          redirect_uri: redirectUri,
          code,
        },
      });
      // Swap for a 60-day long-lived token.
      const long = await api<{ access_token: string; expires_in: number }>("https://graph.instagram.com/access_token", {
        fetch: f,
        query: { grant_type: "ig_exchange_token", client_secret: config.instagram.appSecret, access_token: short.access_token },
      });
      return {
        accessToken: long.access_token,
        // Instagram refreshes with the long-lived token itself.
        refreshToken: long.access_token,
        expiresAt: new Date(Date.now() + long.expires_in * 1000),
      };
    },
  },

  async refresh(_config, refreshToken, f) {
    const r = await api<{ access_token: string; expires_in: number }>("https://graph.instagram.com/refresh_access_token", {
      fetch: f,
      query: { grant_type: "ig_refresh_token", access_token: refreshToken },
    });
    return { accessToken: r.access_token, refreshToken: r.access_token, expiresAt: new Date(Date.now() + r.expires_in * 1000) };
  },

  async discoverAccounts(config, token, f) {
    const me = await api<{ user_id: string; username: string }>(`${graph(config.meta.graphVersion, "graph.instagram.com")}/me`, {
      fetch: f,
      query: { fields: "user_id,username", access_token: token },
    });
    return [{ externalId: me.user_id, displayName: `@${me.username}` }];
  },

  async publish(ctx, input) {
    const id = ctx.account.externalId;
    const q = { access_token: ctx.token };
    if (!input.mediaUrl) throw new Error("Instagram posts need an image or video (mediaUrl).");
    const isVideo = input.mediaType === "video" || input.mediaType === "reel";
    const params: Record<string, string> = { caption: input.text };
    if (input.mediaType === "story") {
      params.media_type = "STORIES";
      params[/\.(mp4|mov)(\?|$)/i.test(input.mediaUrl) ? "video_url" : "image_url"] = input.mediaUrl;
    } else if (isVideo) {
      params.media_type = "REELS";
      params.video_url = input.mediaUrl;
    } else {
      params.image_url = input.mediaUrl;
    }
    const container = await api<{ id: string }>(`${base(ctx)}/${id}/media`, { fetch: ctx.fetch, query: q, form: params });

    // Video containers process asynchronously; wait until FINISHED before publishing.
    if (isVideo || params.video_url) {
      for (let i = 0; i < 20; i++) {
        const s = await api<{ status_code: string }>(`${base(ctx)}/${container.id}`, {
          fetch: ctx.fetch,
          query: { fields: "status_code", ...q },
        });
        if (s.status_code === "FINISHED") break;
        if (s.status_code === "ERROR" || s.status_code === "EXPIRED") throw new Error(`Instagram media processing ${s.status_code}`);
        await sleep(3000);
      }
    }
    const pub = await api<{ id: string }>(`${base(ctx)}/${id}/media_publish`, {
      fetch: ctx.fetch,
      query: q,
      form: { creation_id: container.id },
    });
    return { externalId: pub.id };
  },

  async getAnalytics(ctx, range) {
    const r = await api<{ data: { name: string; total_value?: { value: number } }[] }>(
      `${base(ctx)}/${ctx.account.externalId}/insights`,
      {
        fetch: ctx.fetch,
        query: {
          metric: "reach,views,accounts_engaged,total_interactions,follows_and_unfollows",
          period: "day",
          metric_type: "total_value",
          since: Math.floor(range.since.getTime() / 1000),
          until: Math.floor(range.until.getTime() / 1000),
          access_token: ctx.token,
        },
      },
    );
    return Object.fromEntries(r.data.map((m) => [m.name, m.total_value?.value ?? null]));
  },

  async listComments(ctx, { limit }) {
    const media = await api<{ data: { id: string }[] }>(`${base(ctx)}/${ctx.account.externalId}/media`, {
      fetch: ctx.fetch,
      query: { fields: "id", limit: 5, access_token: ctx.token },
    });
    const out: Comment[] = [];
    for (const m of media.data) {
      const c = await api<{ data: any[] }>(`${base(ctx)}/${m.id}/comments`, {
        fetch: ctx.fetch,
        query: { fields: "id,text,username,timestamp,replies{id,text,username,timestamp}", limit, access_token: ctx.token },
      });
      for (const x of c.data) {
        out.push({
          id: x.id,
          postId: m.id,
          author: x.username,
          text: x.text,
          createdAt: x.timestamp,
          replies: (x.replies?.data ?? []).map((r: any) => ({ id: r.id, author: r.username, text: r.text, createdAt: r.timestamp })),
        });
      }
    }
    return out.slice(0, limit);
  },

  async replyToComment(ctx, commentId, text) {
    return api<{ id: string }>(`${base(ctx)}/${commentId}/replies`, {
      fetch: ctx.fetch,
      query: { access_token: ctx.token },
      form: { message: text },
    });
  },

  async listConversations(ctx: AdapterContext, { limit }) {
    const r = await api<{ data: any[] }>(`${base(ctx)}/${ctx.account.externalId}/conversations`, {
      fetch: ctx.fetch,
      query: {
        platform: "instagram",
        fields: "participants,updated_time,messages.limit(5){id,message,from,created_time}",
        limit,
        access_token: ctx.token,
      },
    });
    return toConversations(r.data, ctx.account.externalId);
  },

  async sendMessage(ctx, recipientId, text) {
    // Only within 24h of the user's last message (7 days with the HUMAN_AGENT tag).
    const r = await api<{ message_id: string }>(`${base(ctx)}/${ctx.account.externalId}/messages`, {
      fetch: ctx.fetch,
      query: { access_token: ctx.token },
      json: { recipient: { id: recipientId }, message: { text } },
    });
    return { id: r.message_id };
  },
};
