import type { Config } from "../config.js";
import type { ConnectedAccount, MediaType, Platform } from "../domain.js";

export interface TokenSet {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: Date;
}

export interface DiscoveredAccount {
  externalId: string;
  displayName: string;
  /** Some platforms issue a per-account token (Facebook Page tokens). Falls back to the user token. */
  accessToken?: string;
}

export interface AdapterContext {
  config: Config;
  account: ConnectedAccount;
  /** Decrypted access token. */
  token: string;
  fetch?: typeof fetch;
}

export interface PublishInput {
  text: string;
  title?: string;
  mediaUrl?: string;
  mediaType: MediaType;
  /** TikTok only: one of creator_info.privacy_level_options. Defaults to SELF_ONLY. */
  privacyLevel?: string;
}

export interface PublishResult {
  externalId: string;
  url?: string;
  /** Some platforms finish processing later (TikTok, Instagram video). */
  pending?: boolean;
}

export interface Comment {
  id: string;
  postId?: string;
  author: string;
  text: string;
  createdAt?: string;
  replies?: Comment[];
}

export interface ConversationMessage {
  id: string;
  from: string;
  text: string;
  createdAt?: string;
}

export interface Conversation {
  id: string;
  participant: string;
  /** Platform id to reply to. */
  recipientId: string;
  updatedAt?: string;
  messages: ConversationMessage[];
}

export interface Capabilities {
  publish: boolean;
  analytics: boolean;
  comments: boolean;
  messages: boolean;
}

export interface OAuthSpec {
  authorizeUrl(config: Config, redirectUri: string, state: string): string;
  exchange(config: Config, code: string, redirectUri: string, f?: typeof fetch): Promise<TokenSet>;
}

export interface PlatformAdapter {
  platform: Platform;
  capabilities: Capabilities;
  /** Absent for WhatsApp, which onboards through Meta Embedded Signup or a provider instead. */
  oauth?: OAuthSpec;
  discoverAccounts(config: Config, token: string, f?: typeof fetch): Promise<DiscoveredAccount[]>;
  publish(ctx: AdapterContext, input: PublishInput): Promise<PublishResult>;
  getAnalytics(ctx: AdapterContext, range: { since: Date; until: Date }): Promise<Record<string, unknown>>;
  listComments(ctx: AdapterContext, opts: { limit: number }): Promise<Comment[]>;
  replyToComment(ctx: AdapterContext, commentId: string, text: string): Promise<{ id: string }>;
  listConversations(ctx: AdapterContext, opts: { limit: number }): Promise<Conversation[]>;
  sendMessage(ctx: AdapterContext, recipientId: string, text: string): Promise<{ id: string }>;
  refresh?(config: Config, refreshToken: string, f?: typeof fetch): Promise<TokenSet>;
}

export class UnsupportedError extends Error {
  constructor(platform: Platform, feature: string, why: string) {
    super(`${platform} does not support ${feature}: ${why}`);
    this.name = "UnsupportedError";
  }
}
