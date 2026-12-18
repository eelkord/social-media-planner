import { createHmac, timingSafeEqual } from "node:crypto";
import type { Config } from "../config.js";
import { decrypt, encrypt, newApiKey, newId, sha256 } from "../crypto.js";
import type { Brand, ConnectedAccount, MediaType, Platform, Post, Workspace } from "../domain.js";
import { adapters, type AdapterContext, type Comment, type Conversation } from "../platforms/index.js";
import { canAddBrand, canSchedulePost, planFor, PlanLimitError, writableBrandIds } from "../plans.js";
import type { Store } from "../store/types.js";
import { NotFoundError, PlatformNotConfiguredError, ReadOnlyBrandError } from "./errors.js";

export interface Services {
  store: Store;
  config: Config;
  fetch?: typeof fetch;
}

// ---------- workspaces and keys ----------

export async function signUp(s: Services, name: string): Promise<{ workspace: Workspace; apiKey: string }> {
  const workspace: Workspace = { id: newId("ws"), name, tier: "free", createdAt: new Date() };
  await s.store.createWorkspace(workspace);
  const apiKey = await issueApiKey(s, workspace.id, "default");
  return { workspace, apiKey };
}

export async function issueApiKey(s: Services, workspaceId: string, label: string): Promise<string> {
  const raw = newApiKey();
  await s.store.createApiKey({ id: newId("key"), workspaceId, hash: sha256(raw), label, createdAt: new Date() });
  return raw;
}

export async function workspaceForApiKey(s: Services, raw: string): Promise<Workspace | undefined> {
  const key = await s.store.getApiKeyByHash(sha256(raw));
  return key ? s.store.getWorkspace(key.workspaceId) : undefined;
}

// ---------- brands ----------

export async function createBrand(s: Services, workspace: Workspace, name: string, voice?: string): Promise<Brand> {
  const brands = await s.store.listBrands(workspace.id);
  if (!canAddBrand(workspace, brands.length)) {
    const plan = planFor(workspace);
    throw new PlanLimitError(
      `The ${plan.name} plan includes ${plan.maxBrands} brand${plan.maxBrands === 1 ? "" : "s"}. Upgrade to add more: ${s.config.publicUrl}/billing`,
      "maxBrands",
      workspace.tier,
    );
  }
  const brand: Brand = { id: newId("br"), workspaceId: workspace.id, name, voice, createdAt: new Date() };
  await s.store.createBrand(brand);
  return brand;
}

export async function getBrandForWorkspace(s: Services, workspace: Workspace, brandId: string): Promise<Brand> {
  const brand = await s.store.getBrand(brandId);
  if (!brand || brand.workspaceId !== workspace.id) throw new NotFoundError("Brand");
  return brand;
}

export async function assertBrandWritable(s: Services, workspace: Workspace, brand: Brand): Promise<void> {
  const writable = writableBrandIds(workspace, await s.store.listBrands(workspace.id));
  if (!writable.has(brand.id)) throw new ReadOnlyBrandError(brand.name);
}

// ---------- OAuth connect ----------

interface ConnectState {
  w: string;
  b: string;
  p: Platform;
  exp: number;
}

function sign(payload: string, key: string) {
  return createHmac("sha256", key).update(payload).digest("base64url");
}

export function makeState(s: Services, workspaceId: string, brandId: string, platform: Platform): string {
  const body = Buffer.from(
    JSON.stringify({ w: workspaceId, b: brandId, p: platform, exp: Date.now() + 15 * 60_000 } satisfies ConnectState),
  ).toString("base64url");
  return `${body}.${sign(body, s.config.tokenEncryptionKey)}`;
}

export function readState(s: Services, state: string): ConnectState {
  const [body, sig] = state.split(".");
  if (!body || !sig) throw new Error("Invalid state");
  const expected = Buffer.from(sign(body, s.config.tokenEncryptionKey));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) throw new Error("Invalid state signature");
  const parsed = JSON.parse(Buffer.from(body, "base64url").toString()) as ConnectState;
  if (parsed.exp < Date.now()) throw new Error("Connect link expired; start again");
  return parsed;
}

export const redirectUri = (s: Services, platform: Platform) => `${s.config.publicUrl}/oauth/${platform}/callback`;

const PLATFORM_NAMES: Record<Platform, string> = {
  instagram: "Instagram",
  facebook: "Facebook",
  youtube: "YouTube",
  tiktok: "TikTok",
  whatsapp: "WhatsApp",
};

/** Whether the server has the developer-app credentials needed to connect accounts on this platform. */
export function platformConfigured(config: Config, platform: Platform): boolean {
  switch (platform) {
    case "facebook":
      return Boolean(config.meta.appId && config.meta.appSecret);
    case "instagram":
      return Boolean(config.instagram.appId && config.instagram.appSecret);
    case "youtube":
      return Boolean(config.google.clientId && config.google.clientSecret);
    case "tiktok":
      return Boolean(config.tiktok.clientKey && config.tiktok.clientSecret);
    case "whatsapp":
      return true; // connected manually with a token the user pastes
  }
}

export function connectUrl(s: Services, workspace: Workspace, brand: Brand, platform: Platform): string {
  if (platform === "whatsapp") return `${s.config.publicUrl}/dashboard/brands/${brand.id}/whatsapp`;
  if (!platformConfigured(s.config, platform)) throw new PlatformNotConfiguredError(PLATFORM_NAMES[platform]);
  const oauth = adapters[platform].oauth!;
  return oauth.authorizeUrl(s.config, redirectUri(s, platform), makeState(s, workspace.id, brand.id, platform));
}

export async function completeOAuth(s: Services, platform: Platform, code: string, state: string): Promise<ConnectedAccount[]> {
  const st = readState(s, state);
  if (st.p !== platform) throw new Error("State does not match platform");
  const adapter = adapters[platform];
  if (!adapter.oauth) throw new Error(`${platform} does not use OAuth connect`);
  const tokens = await adapter.oauth.exchange(s.config, code, redirectUri(s, platform), s.fetch);
  const found = await adapter.discoverAccounts(s.config, tokens.accessToken, s.fetch);
  const saved: ConnectedAccount[] = [];
  for (const acct of found) {
    saved.push(
      await saveAccount(s, st.b, platform, acct.externalId, acct.displayName, {
        accessToken: acct.accessToken ?? tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresAt: acct.accessToken ? undefined : tokens.expiresAt,
      }),
    );
  }
  return saved;
}

export async function saveAccount(
  s: Services,
  brandId: string,
  platform: Platform,
  externalId: string,
  displayName: string,
  tokens: { accessToken: string; refreshToken?: string; expiresAt?: Date },
): Promise<ConnectedAccount> {
  const key = s.config.tokenEncryptionKey;
  return s.store.upsertAccount({
    id: newId("acct"),
    brandId,
    platform,
    externalId,
    displayName,
    accessTokenEnc: encrypt(tokens.accessToken, key),
    refreshTokenEnc: tokens.refreshToken ? encrypt(tokens.refreshToken, key) : undefined,
    tokenExpiresAt: tokens.expiresAt,
    createdAt: new Date(),
  });
}

/** Decrypts the token, refreshing it first if it expires within 5 minutes. */
export async function contextFor(s: Services, account: ConnectedAccount): Promise<AdapterContext> {
  const key = s.config.tokenEncryptionKey;
  const adapter = adapters[account.platform];
  let token = decrypt(account.accessTokenEnc, key);
  const soon = Date.now() + 5 * 60_000;
  if (account.tokenExpiresAt && account.tokenExpiresAt.getTime() < soon && account.refreshTokenEnc && adapter.refresh) {
    const t = await adapter.refresh(s.config, decrypt(account.refreshTokenEnc, key), s.fetch);
    token = t.accessToken;
    const patch = {
      accessTokenEnc: encrypt(t.accessToken, key),
      refreshTokenEnc: t.refreshToken ? encrypt(t.refreshToken, key) : account.refreshTokenEnc,
      tokenExpiresAt: t.expiresAt,
    };
    await s.store.updateAccount(account.id, patch);
    Object.assign(account, patch);
  }
  return { config: s.config, account, token, fetch: s.fetch };
}

async function accountsFor(s: Services, brand: Brand, platforms?: Platform[]) {
  const all = await s.store.listAccounts(brand.id);
  return platforms?.length ? all.filter((a) => platforms.includes(a.platform)) : all;
}

export async function getAccountForWorkspace(s: Services, workspace: Workspace, accountId: string) {
  const account = await s.store.getAccount(accountId);
  if (!account) throw new NotFoundError("Account");
  const brand = await getBrandForWorkspace(s, workspace, account.brandId);
  return { account, brand };
}

// ---------- posts ----------

export interface CreatePostInput {
  brandId: string;
  platforms?: Platform[];
  text: string;
  title?: string;
  mediaUrl?: string;
  mediaType: MediaType;
  privacyLevel?: string;
  scheduledAt?: Date;
}

/** Creates one post per target account. Publishes now unless scheduledAt is set. */
export async function createPosts(s: Services, workspace: Workspace, input: CreatePostInput): Promise<Post[]> {
  const brand = await getBrandForWorkspace(s, workspace, input.brandId);
  await assertBrandWritable(s, workspace, brand);
  const targets = (await accountsFor(s, brand, input.platforms)).filter((a) => adapters[a.platform].capabilities.publish);
  if (targets.length === 0) throw new Error("No connected account on those channels can publish. Connect one first.");

  if (input.scheduledAt) {
    const monthStart = new Date();
    monthStart.setUTCDate(1);
    monthStart.setUTCHours(0, 0, 0, 0);
    const used = await s.store.countScheduledSince(workspace.id, monthStart);
    if (!canSchedulePost(workspace, used + targets.length - 1)) {
      const plan = planFor(workspace);
      throw new PlanLimitError(
        `The ${plan.name} plan includes ${plan.maxScheduledPostsPerMonth} scheduled posts a month. Upgrade for unlimited: ${s.config.publicUrl}/billing`,
        "maxScheduledPostsPerMonth",
        workspace.tier,
      );
    }
  }

  const posts: Post[] = [];
  for (const account of targets) {
    const post: Post = {
      id: newId("post"),
      brandId: brand.id,
      accountId: account.id,
      text: input.text,
      title: input.title,
      mediaUrl: input.mediaUrl,
      mediaType: input.mediaType,
      privacyLevel: account.platform === "tiktok" ? input.privacyLevel : undefined,
      scheduledAt: input.scheduledAt,
      status: input.scheduledAt ? "scheduled" : "publishing",
      createdAt: new Date(),
    };
    await s.store.createPost(post);
    posts.push(input.scheduledAt ? post : await publishPost(s, post));
  }
  return posts;
}

export async function publishPost(s: Services, post: Post): Promise<Post> {
  const account = await s.store.getAccount(post.accountId);
  if (!account) {
    await s.store.updatePost(post.id, { status: "failed", error: "Account disconnected" });
    return { ...post, status: "failed", error: "Account disconnected" };
  }
  try {
    const ctx = await contextFor(s, account);
    const r = await adapters[account.platform].publish(ctx, post);
    const patch = { status: "published" as const, externalId: r.externalId, error: undefined };
    await s.store.updatePost(post.id, patch);
    return { ...post, ...patch };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    await s.store.updatePost(post.id, { status: "failed", error });
    return { ...post, status: "failed", error };
  }
}

/** Publishes due scheduled posts. Call on an interval (see index.ts). */
export async function runScheduler(s: Services, now = new Date()): Promise<number> {
  const due = await s.store.duePosts(now, 25);
  for (const post of due) {
    const brand = await s.store.getBrand(post.brandId);
    const workspace = brand && (await s.store.getWorkspace(brand.workspaceId));
    if (!brand || !workspace) continue;
    const writable = writableBrandIds(workspace, await s.store.listBrands(workspace.id), now);
    if (!writable.has(brand.id)) {
      await s.store.updatePost(post.id, { status: "failed", error: "Brand is read-only on the current plan" });
      continue;
    }
    await s.store.updatePost(post.id, { status: "publishing" });
    await publishPost(s, post);
  }
  return due.length;
}

// ---------- inbox ----------

export interface InboxEntry {
  accountId: string;
  platform: Platform;
  account: string;
  conversations: Conversation[];
  error?: string;
}

export async function listInbox(s: Services, workspace: Workspace, brandId: string, platforms?: Platform[], limit = 10): Promise<InboxEntry[]> {
  const brand = await getBrandForWorkspace(s, workspace, brandId);
  const out: InboxEntry[] = [];
  for (const account of await accountsFor(s, brand, platforms)) {
    if (!adapters[account.platform].capabilities.messages) continue;
    const entry: InboxEntry = { accountId: account.id, platform: account.platform, account: account.displayName, conversations: [] };
    try {
      if (account.platform === "whatsapp") {
        entry.conversations = groupInbound(await s.store.listInboundMessages(account.id, limit * 5)).slice(0, limit);
      } else {
        entry.conversations = await adapters[account.platform].listConversations(await contextFor(s, account), { limit });
      }
    } catch (e) {
      entry.error = e instanceof Error ? e.message : String(e);
    }
    out.push(entry);
  }
  return out;
}

function groupInbound(msgs: { conversationId: string; from: string; fromName?: string; text: string; id: string; receivedAt: Date }[]): Conversation[] {
  const byConv = new Map<string, Conversation>();
  for (const m of msgs) {
    let c = byConv.get(m.conversationId);
    if (!c) {
      c = { id: m.conversationId, participant: m.fromName ?? m.from, recipientId: m.from, updatedAt: m.receivedAt.toISOString(), messages: [] };
      byConv.set(m.conversationId, c);
    }
    c.messages.push({ id: m.id, from: m.fromName ?? m.from, text: m.text, createdAt: m.receivedAt.toISOString() });
  }
  return [...byConv.values()];
}

export async function sendMessage(s: Services, workspace: Workspace, accountId: string, recipientId: string, text: string) {
  const { account, brand } = await getAccountForWorkspace(s, workspace, accountId);
  await assertBrandWritable(s, workspace, brand);
  return adapters[account.platform].sendMessage(await contextFor(s, account), recipientId, text);
}

export async function listComments(s: Services, workspace: Workspace, brandId: string, platforms?: Platform[], limit = 20) {
  const brand = await getBrandForWorkspace(s, workspace, brandId);
  const out: { accountId: string; platform: Platform; comments: Comment[]; error?: string }[] = [];
  for (const account of await accountsFor(s, brand, platforms)) {
    if (!adapters[account.platform].capabilities.comments) continue;
    try {
      out.push({
        accountId: account.id,
        platform: account.platform,
        comments: await adapters[account.platform].listComments(await contextFor(s, account), { limit }),
      });
    } catch (e) {
      out.push({ accountId: account.id, platform: account.platform, comments: [], error: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}

export async function replyToComment(s: Services, workspace: Workspace, accountId: string, commentId: string, text: string) {
  const { account, brand } = await getAccountForWorkspace(s, workspace, accountId);
  await assertBrandWritable(s, workspace, brand);
  return adapters[account.platform].replyToComment(await contextFor(s, account), commentId, text);
}

export async function getAnalytics(s: Services, workspace: Workspace, brandId: string, days: number, platforms?: Platform[]) {
  const brand = await getBrandForWorkspace(s, workspace, brandId);
  const maxDays = planFor(workspace).analyticsHistoryDays;
  const span = maxDays === null ? days : Math.min(days, maxDays);
  const until = new Date();
  const since = new Date(until.getTime() - span * 86_400_000);
  const out: Record<string, unknown> = { days: span };
  for (const account of await accountsFor(s, brand, platforms)) {
    if (!adapters[account.platform].capabilities.analytics) continue;
    try {
      out[`${account.platform}:${account.displayName}`] = await adapters[account.platform].getAnalytics(await contextFor(s, account), { since, until });
    } catch (e) {
      out[`${account.platform}:${account.displayName}`] = { error: e instanceof Error ? e.message : String(e) };
    }
  }
  return out;
}
