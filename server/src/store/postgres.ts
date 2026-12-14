import { readFile } from "node:fs/promises";
import pg from "pg";
import type { ApiKey, Brand, ConnectedAccount, InboundMessage, OAuthClient, OAuthCode, OAuthToken, Post, Workspace } from "../domain.js";
import type { Store } from "./types.js";

const toCamel = (s: string) => s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
const toSnake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** Column renames where the SQL name differs from the camelCase field. */
const MESSAGE_COLS: Record<string, string> = { from: "from_id" };

function rowTo<T>(row: Record<string, unknown>, renames: Record<string, string> = {}): T {
  const inverse = Object.fromEntries(Object.entries(renames).map(([k, v]) => [v, k]));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (v === null) continue;
    out[inverse[k] ?? toCamel(k)] = v;
  }
  return out as T;
}

export class PostgresStore implements Store {
  constructor(private pool: pg.Pool) {}

  static async connect(databaseUrl: string): Promise<PostgresStore> {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const schema = await readFile(new URL("../../src/db/schema.sql", import.meta.url), "utf8").catch(() =>
      readFile(new URL("../db/schema.sql", import.meta.url), "utf8"),
    );
    await pool.query(schema);
    return new PostgresStore(pool);
  }

  private async insert(table: string, obj: object, renames: Record<string, string> = {}) {
    const entries = Object.entries(obj).filter(([, v]) => v !== undefined);
    const cols = entries.map(([k]) => renames[k] ?? toSnake(k));
    const params = entries.map((_, i) => `$${i + 1}`);
    await this.pool.query(
      `insert into ${table} (${cols.join(", ")}) values (${params.join(", ")})`,
      entries.map(([, v]) => v),
    );
  }

  private async update(table: string, id: string, patch: object) {
    const entries = Object.entries(patch);
    if (entries.length === 0) return;
    const sets = entries.map(([k], i) => `${toSnake(k)} = $${i + 2}`);
    await this.pool.query(`update ${table} set ${sets.join(", ")} where id = $1`, [
      id,
      ...entries.map(([, v]) => v ?? null),
    ]);
  }

  private async one<T>(sql: string, args: unknown[], renames?: Record<string, string>): Promise<T | undefined> {
    const { rows } = await this.pool.query(sql, args);
    return rows[0] ? rowTo<T>(rows[0], renames) : undefined;
  }

  private async many<T>(sql: string, args: unknown[], renames?: Record<string, string>): Promise<T[]> {
    const { rows } = await this.pool.query(sql, args);
    return rows.map((r) => rowTo<T>(r, renames));
  }

  createWorkspace(w: Workspace) {
    return this.insert("workspaces", w);
  }
  getWorkspace(id: string) {
    return this.one<Workspace>("select * from workspaces where id = $1", [id]);
  }
  getWorkspaceByStripeCustomer(customerId: string) {
    return this.one<Workspace>("select * from workspaces where stripe_customer_id = $1", [customerId]);
  }
  updateWorkspace(id: string, patch: Partial<Workspace>) {
    return this.update("workspaces", id, patch);
  }

  createApiKey(k: ApiKey) {
    return this.insert("api_keys", k);
  }
  getApiKeyByHash(hash: string) {
    return this.one<ApiKey>("select * from api_keys where hash = $1", [hash]);
  }

  createBrand(b: Brand) {
    return this.insert("brands", b);
  }
  listBrands(workspaceId: string) {
    return this.many<Brand>("select * from brands where workspace_id = $1 order by created_at", [workspaceId]);
  }
  getBrand(id: string) {
    return this.one<Brand>("select * from brands where id = $1", [id]);
  }
  updateBrand(id: string, patch: Partial<Brand>) {
    return this.update("brands", id, patch);
  }

  async upsertAccount(a: ConnectedAccount) {
    const { rows } = await this.pool.query(
      `insert into connected_accounts
         (id, brand_id, platform, external_id, display_name, access_token_enc, refresh_token_enc, token_expires_at, created_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       on conflict (brand_id, platform, external_id) do update set
         display_name = excluded.display_name,
         access_token_enc = excluded.access_token_enc,
         refresh_token_enc = coalesce(excluded.refresh_token_enc, connected_accounts.refresh_token_enc),
         token_expires_at = excluded.token_expires_at
       returning *`,
      [
        a.id,
        a.brandId,
        a.platform,
        a.externalId,
        a.displayName,
        a.accessTokenEnc,
        a.refreshTokenEnc ?? null,
        a.tokenExpiresAt ?? null,
        a.createdAt,
      ],
    );
    return rowTo<ConnectedAccount>(rows[0]);
  }
  listAccounts(brandId: string) {
    return this.many<ConnectedAccount>("select * from connected_accounts where brand_id = $1", [brandId]);
  }
  getAccount(id: string) {
    return this.one<ConnectedAccount>("select * from connected_accounts where id = $1", [id]);
  }
  findAccountByExternalId(platform: string, externalId: string) {
    return this.one<ConnectedAccount>(
      "select * from connected_accounts where platform = $1 and external_id = $2 limit 1",
      [platform, externalId],
    );
  }
  updateAccount(id: string, patch: Partial<ConnectedAccount>) {
    return this.update("connected_accounts", id, patch);
  }
  async deleteAccount(id: string) {
    await this.pool.query("delete from connected_accounts where id = $1", [id]);
  }

  createPost(p: Post) {
    return this.insert("posts", p);
  }
  updatePost(id: string, patch: Partial<Post>) {
    return this.update("posts", id, patch);
  }
  getPost(id: string) {
    return this.one<Post>("select * from posts where id = $1", [id]);
  }
  listPosts(brandId: string, opts?: { status?: Post["status"] }) {
    return opts?.status
      ? this.many<Post>("select * from posts where brand_id = $1 and status = $2 order by created_at desc", [
          brandId,
          opts.status,
        ])
      : this.many<Post>("select * from posts where brand_id = $1 order by created_at desc", [brandId]);
  }
  async duePosts(now: Date, limit: number) {
    // Claim rows atomically so two workers never publish the same post.
    return this.many<Post>(
      `update posts set status = 'publishing'
       where id in (
         select id from posts where status = 'scheduled' and scheduled_at <= $1
         order by scheduled_at limit $2 for update skip locked)
       returning *`,
      [now, limit],
    );
  }
  async countScheduledSince(workspaceId: string, since: Date) {
    const { rows } = await this.pool.query(
      `select count(*)::int as n from posts p join brands b on b.id = p.brand_id
       where b.workspace_id = $1 and p.scheduled_at is not null and p.created_at >= $2`,
      [workspaceId, since],
    );
    return rows[0]?.n ?? 0;
  }

  addInboundMessage(m: InboundMessage) {
    return this.insert("inbound_messages", m, MESSAGE_COLS);
  }
  listInboundMessages(accountId: string, limit: number) {
    return this.many<InboundMessage>(
      "select * from inbound_messages where account_id = $1 order by received_at desc limit $2",
      [accountId, limit],
      MESSAGE_COLS,
    );
  }

  async createOAuthClient(c: OAuthClient) {
    await this.pool.query("insert into oauth_clients (client_id, info, created_at) values ($1, $2, $3)", [c.clientId, JSON.stringify(c.info), c.createdAt]);
  }
  getOAuthClient(clientId: string) {
    return this.one<OAuthClient>("select * from oauth_clients where client_id = $1", [clientId]);
  }
  createOAuthCode(c: OAuthCode) {
    return this.insert("oauth_codes", c);
  }
  takeOAuthCode(codeHash: string) {
    return this.one<OAuthCode>("delete from oauth_codes where code_hash = $1 returning *", [codeHash]);
  }
  getOAuthCode(codeHash: string) {
    return this.one<OAuthCode>("select * from oauth_codes where code_hash = $1", [codeHash]);
  }
  createOAuthToken(t: OAuthToken) {
    return this.insert("oauth_tokens", t);
  }
  getOAuthToken(tokenHash: string) {
    return this.one<OAuthToken>("select * from oauth_tokens where token_hash = $1", [tokenHash]);
  }
  async revokeOAuthToken(tokenHash: string) {
    await this.pool.query("update oauth_tokens set revoked = true where token_hash = $1", [tokenHash]);
  }
}
