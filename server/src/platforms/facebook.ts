import { api } from "./http.js";
import { graph, toConversations } from "./meta-common.js";
import type { Comment, PlatformAdapter } from "./types.js";

/** Facebook Pages + Messenger. Serving customers needs Advanced Access (App Review) and Business Verification. */
const SCOPES = [
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_posts",
  "pages_manage_engagement",
  "pages_messaging",
  "pages_manage_metadata",
  "read_insights",
  "business_management",
];

export const facebook: PlatformAdapter = {
  platform: "facebook",
  capabilities: { publish: true, analytics: true, comments: true, messages: true },

  oauth: {
    authorizeUrl(config, redirectUri, state) {
      const u = new URL(`https://www.facebook.com/${config.meta.graphVersion}/dialog/oauth`);
      u.search = new URLSearchParams({
        client_id: config.meta.appId ?? "",
        redirect_uri: redirectUri,
        state,
        scope: SCOPES.join(","),
      }).toString();
      return u.toString();
    },
    async exchange(config, code, redirectUri, f) {
      const g = graph(config.meta.graphVersion);
      const short = await api<{ access_token: string }>(`${g}/oauth/access_token`, {
        fetch: f,
        query: { client_id: config.meta.appId, client_secret: config.meta.appSecret, redirect_uri: redirectUri, code },
      });
      // Page tokens derived from a long-lived user token do not expire.
      const long = await api<{ access_token: string }>(`${g}/oauth/access_token`, {
        fetch: f,
        query: {
          grant_type: "fb_exchange_token",
          client_id: config.meta.appId,
          client_secret: config.meta.appSecret,
          fb_exchange_token: short.access_token,
        },
      });
      return { accessToken: long.access_token };
    },
  },

  async discoverAccounts(config, token, f) {
    const r = await api<{ data: { id: string; name: string; access_token: string }[] }>(
      `${graph(config.meta.graphVersion)}/me/accounts`,
      { fetch: f, query: { fields: "id,name,access_token", access_token: token } },
    );
    return r.data.map((p) => ({ externalId: p.id, displayName: p.name, accessToken: p.access_token }));
  },

  async publish(ctx, input) {
    const g = graph(ctx.config.meta.graphVersion);
    const page = ctx.account.externalId;
    const q = { access_token: ctx.token };
    let r: { id: string; post_id?: string };
    if (!input.mediaUrl || input.mediaType === "text") {
      r = await api(`${g}/${page}/feed`, { fetch: ctx.fetch, query: q, form: { message: input.text } });
    } else if (input.mediaType === "image") {
      r = await api(`${g}/${page}/photos`, { fetch: ctx.fetch, query: q, form: { url: input.mediaUrl, caption: input.text } });
    } else {
      r = await api(`${g}/${page}/videos`, {
        fetch: ctx.fetch,
        query: q,
        form: { file_url: input.mediaUrl, description: input.text, ...(input.title ? { title: input.title } : {}) },
      });
    }
    const id = r.post_id ?? r.id;
    return { externalId: id, url: `https://www.facebook.com/${id}` };
  },

  async getAnalytics(ctx, range) {
    const r = await api<{ data: { name: string; values: { value: number }[] }[] }>(
      `${graph(ctx.config.meta.graphVersion)}/${ctx.account.externalId}/insights`,
      {
        fetch: ctx.fetch,
        query: {
          metric: "page_impressions_unique,page_post_engagements,page_follows",
          period: "day",
          since: Math.floor(range.since.getTime() / 1000),
          until: Math.floor(range.until.getTime() / 1000),
          access_token: ctx.token,
        },
      },
    );
    return Object.fromEntries(r.data.map((m) => [m.name, m.values.reduce((s, v) => s + (Number(v.value) || 0), 0)]));
  },

  async listComments(ctx, { limit }) {
    const r = await api<{ data: any[] }>(`${graph(ctx.config.meta.graphVersion)}/${ctx.account.externalId}/posts`, {
      fetch: ctx.fetch,
      query: {
        fields: `id,comments.limit(${limit}){id,message,from,created_time,comments{id,message,from,created_time}}`,
        limit: 5,
        access_token: ctx.token,
      },
    });
    const out: Comment[] = [];
    for (const p of r.data) {
      for (const c of p.comments?.data ?? []) {
        out.push({
          id: c.id,
          postId: p.id,
          author: c.from?.name ?? "unknown",
          text: c.message,
          createdAt: c.created_time,
          replies: (c.comments?.data ?? []).map((x: any) => ({
            id: x.id,
            author: x.from?.name ?? "unknown",
            text: x.message,
            createdAt: x.created_time,
          })),
        });
      }
    }
    return out.slice(0, limit);
  },

  async replyToComment(ctx, commentId, text) {
    return api<{ id: string }>(`${graph(ctx.config.meta.graphVersion)}/${commentId}/comments`, {
      fetch: ctx.fetch,
      query: { access_token: ctx.token },
      form: { message: text },
    });
  },

  async listConversations(ctx, { limit }) {
    const r = await api<{ data: any[] }>(`${graph(ctx.config.meta.graphVersion)}/${ctx.account.externalId}/conversations`, {
      fetch: ctx.fetch,
      query: {
        platform: "messenger",
        fields: "participants,updated_time,messages.limit(5){id,message,from,created_time}",
        limit,
        access_token: ctx.token,
      },
    });
    return toConversations(r.data, ctx.account.externalId);
  },

  async sendMessage(ctx, recipientId, text) {
    const r = await api<{ message_id: string }>(`${graph(ctx.config.meta.graphVersion)}/${ctx.account.externalId}/messages`, {
      fetch: ctx.fetch,
      query: { access_token: ctx.token },
      json: { recipient: { id: recipientId }, messaging_type: "RESPONSE", message: { text } },
    });
    return { id: r.message_id };
  },
};
