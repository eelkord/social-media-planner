import { api } from "./http.js";
import { UnsupportedError, type PlatformAdapter, type TokenSet } from "./types.js";

/**
 * TikTok Content Posting API (Direct Post). Until TikTok audits the app, every post is private
 * (SELF_ONLY) and at most 5 users can post per day. Comments and DMs are not offered to new apps.
 */
const SCOPES = ["user.info.basic", "user.info.stats", "video.publish", "video.list"];
const TT = "https://open.tiktokapis.com/v2";

async function token(config: { tiktok: { clientKey?: string; clientSecret?: string } }, form: Record<string, string>, f?: typeof fetch): Promise<TokenSet> {
  const r = await api<{ access_token: string; refresh_token: string; expires_in: number }>(`${TT}/oauth/token/`, {
    fetch: f,
    form: { client_key: config.tiktok.clientKey ?? "", client_secret: config.tiktok.clientSecret ?? "", ...form },
  });
  return { accessToken: r.access_token, refreshToken: r.refresh_token, expiresAt: new Date(Date.now() + r.expires_in * 1000) };
}

export interface CreatorInfo {
  creator_nickname: string;
  privacy_level_options: string[];
  comment_disabled: boolean;
  duet_disabled: boolean;
  stitch_disabled: boolean;
  max_video_post_duration_sec: number;
}

/** The audit requires showing these to the creator before posting; exposed so the MCP tool can surface them. */
export async function getCreatorInfo(accessToken: string, f?: typeof fetch): Promise<CreatorInfo> {
  const r = await api<{ data: CreatorInfo }>(`${TT}/post/publish/creator_info/query/`, { fetch: f, token: accessToken, json: {} });
  return r.data;
}

export const tiktok: PlatformAdapter = {
  platform: "tiktok",
  capabilities: { publish: true, analytics: true, comments: false, messages: false },

  oauth: {
    authorizeUrl(config, redirectUri, state) {
      const u = new URL("https://www.tiktok.com/v2/auth/authorize/");
      u.search = new URLSearchParams({
        client_key: config.tiktok.clientKey ?? "",
        scope: SCOPES.join(","),
        response_type: "code",
        redirect_uri: redirectUri,
        state,
      }).toString();
      return u.toString();
    },
    exchange(config, code, redirectUri, f) {
      return token(config, { code, grant_type: "authorization_code", redirect_uri: redirectUri }, f);
    },
  },

  refresh(config, refreshToken, f) {
    return token(config, { refresh_token: refreshToken, grant_type: "refresh_token" }, f);
  },

  async discoverAccounts(_config, accessToken, f) {
    const r = await api<{ data: { user: { open_id: string; display_name: string } } }>(`${TT}/user/info/`, {
      fetch: f,
      token: accessToken,
      query: { fields: "open_id,display_name" },
    });
    return [{ externalId: r.data.user.open_id, displayName: r.data.user.display_name }];
  },

  async publish(ctx, input) {
    if (!input.mediaUrl || !["video", "reel"].includes(input.mediaType)) {
      throw new Error("TikTok posts need a video (mediaUrl with mediaType video or reel).");
    }
    const info = await getCreatorInfo(ctx.token, ctx.fetch);
    const privacy = input.privacyLevel ?? "SELF_ONLY";
    if (!info.privacy_level_options.includes(privacy)) {
      throw new Error(`TikTok privacy "${privacy}" not allowed for this creator. Options: ${info.privacy_level_options.join(", ")}`);
    }
    const r = await api<{ data: { publish_id: string } }>(`${TT}/post/publish/video/init/`, {
      fetch: ctx.fetch,
      token: ctx.token,
      json: {
        post_info: {
          title: input.text.slice(0, 2200),
          privacy_level: privacy,
          disable_comment: info.comment_disabled,
          disable_duet: info.duet_disabled,
          disable_stitch: info.stitch_disabled,
        },
        // PULL_FROM_URL requires the media domain to be verified in the TikTok developer portal.
        source_info: { source: "PULL_FROM_URL", video_url: input.mediaUrl },
      },
    });
    return { externalId: r.data.publish_id, pending: true };
  },

  async getAnalytics(ctx) {
    const user = await api<{ data: { user: Record<string, number> } }>(`${TT}/user/info/`, {
      fetch: ctx.fetch,
      token: ctx.token,
      query: { fields: "follower_count,following_count,likes_count,video_count" },
    });
    const videos = await api<{ data: { videos: any[] } }>(`${TT}/video/list/`, {
      fetch: ctx.fetch,
      token: ctx.token,
      query: { fields: "id,title,create_time,view_count,like_count,comment_count,share_count" },
      json: { max_count: 20 },
    });
    return { ...user.data.user, recentVideos: videos.data.videos };
  },

  async listComments() {
    throw new UnsupportedError("tiktok", "comments", "TikTok's comment scopes are not granted to new apps; planned for phase 2");
  },
  async replyToComment() {
    throw new UnsupportedError("tiktok", "comments", "TikTok's comment scopes are not granted to new apps; planned for phase 2");
  },
  async listConversations() {
    throw new UnsupportedError("tiktok", "direct messages", "TikTok Business Messaging API is a partner-only beta");
  },
  async sendMessage() {
    throw new UnsupportedError("tiktok", "direct messages", "TikTok Business Messaging API is a partner-only beta");
  },
};
