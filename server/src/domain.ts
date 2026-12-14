export type Tier = "free" | "pro" | "company";

export type Platform = "instagram" | "facebook" | "youtube" | "tiktok" | "whatsapp";
export const PLATFORMS: Platform[] = ["instagram", "facebook", "youtube", "tiktok", "whatsapp"];

export interface Workspace {
  id: string;
  name: string;
  tier: Tier;
  stripeCustomerId?: string;
  stripeSubscriptionId?: string;
  /** While set and in the future, over-limit brands stay writable (downgrade or failed payment). */
  graceUntil?: Date;
  createdAt: Date;
}

export interface ApiKey {
  id: string;
  workspaceId: string;
  /** sha256 of the raw key. The raw key is shown once and never stored. */
  hash: string;
  label: string;
  createdAt: Date;
}

export interface Brand {
  id: string;
  workspaceId: string;
  name: string;
  /** Free-text notes on tone, used by the brand-voice skill. */
  voice?: string;
  createdAt: Date;
}

export interface ConnectedAccount {
  id: string;
  brandId: string;
  platform: Platform;
  /** Platform-side id: IG user id, FB page id, YouTube channel id, TikTok open_id, WhatsApp phone number id. */
  externalId: string;
  displayName: string;
  /** Encrypted with TOKEN_ENCRYPTION_KEY (see crypto.ts). */
  accessTokenEnc: string;
  refreshTokenEnc?: string;
  tokenExpiresAt?: Date;
  createdAt: Date;
}

export type MediaType = "text" | "image" | "video" | "reel" | "story";
export type PostStatus = "draft" | "scheduled" | "publishing" | "published" | "failed";

export interface Post {
  id: string;
  brandId: string;
  /** One post row per target account so each channel can succeed or fail on its own. */
  accountId: string;
  text: string;
  title?: string;
  mediaUrl?: string;
  mediaType: MediaType;
  /** TikTok privacy level chosen by the creator. */
  privacyLevel?: string;
  scheduledAt?: Date;
  status: PostStatus;
  externalId?: string;
  error?: string;
  createdAt: Date;
}

/** Inbound messages delivered by webhooks (WhatsApp has no list API, so they live here). */
export interface InboundMessage {
  id: string;
  accountId: string;
  conversationId: string;
  from: string;
  fromName?: string;
  text: string;
  receivedAt: Date;
}
