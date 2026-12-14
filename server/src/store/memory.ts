import type { ApiKey, Brand, ConnectedAccount, InboundMessage, OAuthClient, OAuthCode, OAuthToken, Post, Workspace } from "../domain.js";
import type { Store } from "./types.js";

/** In-memory store for tests and local development without Postgres. */
export class MemoryStore implements Store {
  workspaces = new Map<string, Workspace>();
  apiKeys = new Map<string, ApiKey>();
  brands = new Map<string, Brand>();
  accounts = new Map<string, ConnectedAccount>();
  posts = new Map<string, Post>();
  messages: InboundMessage[] = [];
  oauthClients = new Map<string, OAuthClient>();
  oauthCodes = new Map<string, OAuthCode>();
  oauthTokens = new Map<string, OAuthToken>();

  async createWorkspace(w: Workspace) {
    this.workspaces.set(w.id, { ...w });
  }
  async getWorkspace(id: string) {
    return this.workspaces.get(id);
  }
  async getWorkspaceByStripeCustomer(customerId: string) {
    return [...this.workspaces.values()].find((w) => w.stripeCustomerId === customerId);
  }
  async updateWorkspace(id: string, patch: Partial<Workspace>) {
    const w = this.workspaces.get(id);
    if (w) this.workspaces.set(id, { ...w, ...patch });
  }

  async createApiKey(k: ApiKey) {
    this.apiKeys.set(k.hash, k);
  }
  async getApiKeyByHash(hash: string) {
    return this.apiKeys.get(hash);
  }

  async createBrand(b: Brand) {
    this.brands.set(b.id, { ...b });
  }
  async listBrands(workspaceId: string) {
    return [...this.brands.values()]
      .filter((b) => b.workspaceId === workspaceId)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }
  async getBrand(id: string) {
    return this.brands.get(id);
  }
  async updateBrand(id: string, patch: Partial<Brand>) {
    const b = this.brands.get(id);
    if (b) this.brands.set(id, { ...b, ...patch });
  }

  async upsertAccount(a: ConnectedAccount) {
    const existing = [...this.accounts.values()].find(
      (x) => x.brandId === a.brandId && x.platform === a.platform && x.externalId === a.externalId,
    );
    const saved = existing ? { ...a, id: existing.id, createdAt: existing.createdAt } : a;
    this.accounts.set(saved.id, saved);
    return saved;
  }
  async listAccounts(brandId: string) {
    return [...this.accounts.values()].filter((a) => a.brandId === brandId);
  }
  async getAccount(id: string) {
    return this.accounts.get(id);
  }
  async findAccountByExternalId(platform: string, externalId: string) {
    return [...this.accounts.values()].find((a) => a.platform === platform && a.externalId === externalId);
  }
  async updateAccount(id: string, patch: Partial<ConnectedAccount>) {
    const a = this.accounts.get(id);
    if (a) this.accounts.set(id, { ...a, ...patch });
  }
  async deleteAccount(id: string) {
    this.accounts.delete(id);
  }

  async createPost(p: Post) {
    this.posts.set(p.id, { ...p });
  }
  async updatePost(id: string, patch: Partial<Post>) {
    const p = this.posts.get(id);
    if (p) this.posts.set(id, { ...p, ...patch });
  }
  async getPost(id: string) {
    return this.posts.get(id);
  }
  async listPosts(brandId: string, opts?: { status?: Post["status"] }) {
    return [...this.posts.values()].filter(
      (p) => p.brandId === brandId && (!opts?.status || p.status === opts.status),
    );
  }
  async duePosts(now: Date, limit: number) {
    return [...this.posts.values()]
      .filter((p) => p.status === "scheduled" && p.scheduledAt && p.scheduledAt <= now)
      .sort((a, b) => a.scheduledAt!.getTime() - b.scheduledAt!.getTime())
      .slice(0, limit);
  }
  async countScheduledSince(workspaceId: string, since: Date) {
    const brandIds = new Set((await this.listBrands(workspaceId)).map((b) => b.id));
    return [...this.posts.values()].filter(
      (p) => brandIds.has(p.brandId) && p.scheduledAt && p.createdAt >= since,
    ).length;
  }

  async addInboundMessage(m: InboundMessage) {
    this.messages.push(m);
  }
  async listInboundMessages(accountId: string, limit: number) {
    return this.messages
      .filter((m) => m.accountId === accountId)
      .sort((a, b) => b.receivedAt.getTime() - a.receivedAt.getTime())
      .slice(0, limit);
  }

  async createOAuthClient(c: OAuthClient) {
    this.oauthClients.set(c.clientId, c);
  }
  async getOAuthClient(clientId: string) {
    return this.oauthClients.get(clientId);
  }
  async createOAuthCode(c: OAuthCode) {
    this.oauthCodes.set(c.codeHash, c);
  }
  async takeOAuthCode(codeHash: string) {
    const c = this.oauthCodes.get(codeHash);
    this.oauthCodes.delete(codeHash);
    return c;
  }
  async getOAuthCode(codeHash: string) {
    return this.oauthCodes.get(codeHash);
  }
  async createOAuthToken(t: OAuthToken) {
    this.oauthTokens.set(t.tokenHash, { ...t });
  }
  async getOAuthToken(tokenHash: string) {
    return this.oauthTokens.get(tokenHash);
  }
  async revokeOAuthToken(tokenHash: string) {
    const t = this.oauthTokens.get(tokenHash);
    if (t) t.revoked = true;
  }
}
