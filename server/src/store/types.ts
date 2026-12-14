import type { ApiKey, Brand, ConnectedAccount, InboundMessage, OAuthClient, OAuthCode, OAuthToken, Post, Workspace } from "../domain.js";

export interface Store {
  createWorkspace(w: Workspace): Promise<void>;
  getWorkspace(id: string): Promise<Workspace | undefined>;
  getWorkspaceByStripeCustomer(customerId: string): Promise<Workspace | undefined>;
  updateWorkspace(id: string, patch: Partial<Omit<Workspace, "id">>): Promise<void>;

  createApiKey(k: ApiKey): Promise<void>;
  getApiKeyByHash(hash: string): Promise<ApiKey | undefined>;

  createBrand(b: Brand): Promise<void>;
  listBrands(workspaceId: string): Promise<Brand[]>;
  getBrand(id: string): Promise<Brand | undefined>;
  updateBrand(id: string, patch: Partial<Pick<Brand, "name" | "voice">>): Promise<void>;

  upsertAccount(a: ConnectedAccount): Promise<ConnectedAccount>;
  listAccounts(brandId: string): Promise<ConnectedAccount[]>;
  getAccount(id: string): Promise<ConnectedAccount | undefined>;
  findAccountByExternalId(platform: string, externalId: string): Promise<ConnectedAccount | undefined>;
  updateAccount(id: string, patch: Partial<Omit<ConnectedAccount, "id">>): Promise<void>;
  deleteAccount(id: string): Promise<void>;

  createPost(p: Post): Promise<void>;
  updatePost(id: string, patch: Partial<Omit<Post, "id">>): Promise<void>;
  getPost(id: string): Promise<Post | undefined>;
  listPosts(brandId: string, opts?: { status?: Post["status"] }): Promise<Post[]>;
  /** Scheduled posts whose time has come, oldest first. */
  duePosts(now: Date, limit: number): Promise<Post[]>;
  countScheduledSince(workspaceId: string, since: Date): Promise<number>;

  addInboundMessage(m: InboundMessage): Promise<void>;
  listInboundMessages(accountId: string, limit: number): Promise<InboundMessage[]>;

  createOAuthClient(c: OAuthClient): Promise<void>;
  getOAuthClient(clientId: string): Promise<OAuthClient | undefined>;
  createOAuthCode(c: OAuthCode): Promise<void>;
  /** Returns and deletes the code, so each code works once. */
  takeOAuthCode(codeHash: string): Promise<OAuthCode | undefined>;
  getOAuthCode(codeHash: string): Promise<OAuthCode | undefined>;
  createOAuthToken(t: OAuthToken): Promise<void>;
  getOAuthToken(tokenHash: string): Promise<OAuthToken | undefined>;
  revokeOAuthToken(tokenHash: string): Promise<void>;
}
