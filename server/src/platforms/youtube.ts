import { api, PlatformApiError } from "./http.js";
import { UnsupportedError, type PlatformAdapter, type TokenSet } from "./types.js";

/**
 * YouTube Data API v3 + YouTube Analytics API. Default quota: 100 uploads/day and 10,000 units/day
 * for everything else, shared across all customers; request more via the YouTube API compliance audit.
 */
const SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.force-ssl",
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/yt-analytics.readonly",
];
const YT = "https://www.googleapis.com/youtube/v3";

async function token(config: { google: { clientId?: string; clientSecret?: string } }, form: Record<string, string>, f?: typeof fetch): Promise<TokenSet> {
  const r = await api<{ access_token: string; refresh_token?: string; expires_in: number }>("https://oauth2.googleapis.com/token", {
    fetch: f,
    form: { client_id: config.google.clientId ?? "", client_secret: config.google.clientSecret ?? "", ...form },
  });
  return { accessToken: r.access_token, refreshToken: r.refresh_token, expiresAt: new Date(Date.now() + r.expires_in * 1000) };
}

export const youtube: PlatformAdapter = {
  platform: "youtube",
  capabilities: { publish: true, analytics: true, comments: true, messages: false },

  oauth: {
    authorizeUrl(config, redirectUri, state) {
      const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      u.search = new URLSearchParams({
        client_id: config.google.clientId ?? "",
        redirect_uri: redirectUri,
        response_type: "code",
        scope: SCOPES.join(" "),
        access_type: "offline",
        prompt: "consent",
        include_granted_scopes: "true",
        state,
      }).toString();
      return u.toString();
    },
    exchange(config, code, redirectUri, f) {
      return token(config, { code, redirect_uri: redirectUri, grant_type: "authorization_code" }, f);
    },
  },

  refresh(config, refreshToken, f) {
    return token(config, { refresh_token: refreshToken, grant_type: "refresh_token" }, f);
  },

  async discoverAccounts(_config, accessToken, f) {
    const r = await api<{ items?: { id: string; snippet: { title: string } }[] }>(`${YT}/channels`, {
      fetch: f,
      token: accessToken,
      query: { part: "snippet", mine: "true" },
    });
    return (r.items ?? []).map((c) => ({ externalId: c.id, displayName: c.snippet.title }));
  },

  async publish(ctx, input) {
    if (!input.mediaUrl || !["video", "reel"].includes(input.mediaType)) {
      throw new Error("YouTube posts need a video (mediaUrl with mediaType video or reel).");
    }
    const f = ctx.fetch ?? fetch;
    // MVP: buffers the file in memory. Stream in chunks for large videos.
    const media = await f(input.mediaUrl);
    if (!media.ok) throw new Error(`Could not download video: HTTP ${media.status}`);
    const bytes = new Uint8Array(await media.arrayBuffer());
    const contentType = media.headers.get("content-type") ?? "video/*";

    const init = await f(`https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${ctx.token}`,
        "content-type": "application/json; charset=UTF-8",
        "x-upload-content-type": contentType,
        "x-upload-content-length": String(bytes.byteLength),
      },
      body: JSON.stringify({
        snippet: {
          title: (input.title ?? input.text.split("\n")[0] ?? "Untitled").slice(0, 100),
          description: input.text.slice(0, 5000),
          categoryId: "22",
        },
        status: { privacyStatus: "public", selfDeclaredMadeForKids: false },
      }),
    });
    const location = init.headers.get("location");
    if (!init.ok || !location) throw new PlatformApiError("YouTube upload init failed", init.status, await init.text());

    const up = await f(location, { method: "PUT", headers: { "content-type": contentType }, body: bytes });
    const video = (await up.json()) as { id?: string; error?: { message: string } };
    if (!up.ok || !video.id) throw new PlatformApiError(video.error?.message ?? "YouTube upload failed", up.status, video);
    return { externalId: video.id, url: `https://www.youtube.com/watch?v=${video.id}` };
  },

  async getAnalytics(ctx, range) {
    const day = (d: Date) => d.toISOString().slice(0, 10);
    const r = await api<{ columnHeaders: { name: string }[]; rows?: number[][] }>(
      "https://youtubeanalytics.googleapis.com/v2/reports",
      {
        fetch: ctx.fetch,
        token: ctx.token,
        query: {
          ids: "channel==MINE",
          startDate: day(range.since),
          endDate: day(range.until),
          metrics: "views,estimatedMinutesWatched,likes,comments,shares,subscribersGained,subscribersLost",
        },
      },
    );
    const row = r.rows?.[0] ?? [];
    return Object.fromEntries(r.columnHeaders.map((h, i) => [h.name, row[i] ?? 0]));
  },

  async listComments(ctx, { limit }) {
    const r = await api<{ items: any[] }>(`${YT}/commentThreads`, {
      fetch: ctx.fetch,
      token: ctx.token,
      query: { part: "snippet,replies", allThreadsRelatedToChannelId: ctx.account.externalId, maxResults: Math.min(limit, 100), order: "time" },
    });
    return r.items.map((t) => {
      const top = t.snippet.topLevelComment;
      return {
        id: top.id,
        postId: t.snippet.videoId,
        author: top.snippet.authorDisplayName,
        text: top.snippet.textOriginal ?? top.snippet.textDisplay,
        createdAt: top.snippet.publishedAt,
        replies: (t.replies?.comments ?? []).map((c: any) => ({
          id: c.id,
          author: c.snippet.authorDisplayName,
          text: c.snippet.textOriginal ?? c.snippet.textDisplay,
          createdAt: c.snippet.publishedAt,
        })),
      };
    });
  },

  async replyToComment(ctx, commentId, text) {
    const r = await api<{ id: string }>(`${YT}/comments`, {
      fetch: ctx.fetch,
      token: ctx.token,
      query: { part: "snippet" },
      json: { snippet: { parentId: commentId, textOriginal: text } },
    });
    return { id: r.id };
  },

  async listConversations() {
    throw new UnsupportedError("youtube", "direct messages", "YouTube has no DMs");
  },
  async sendMessage() {
    throw new UnsupportedError("youtube", "direct messages", "YouTube has no DMs");
  },
};
