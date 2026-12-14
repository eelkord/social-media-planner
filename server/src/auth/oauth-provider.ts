import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { Response } from "express";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import { InvalidGrantError, InvalidTargetError, InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { AuthorizationParams, OAuthServerProvider } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import type { Config } from "../config.js";
import { sha256 } from "../crypto.js";
import type { OAuthToken } from "../domain.js";
import type { Store } from "../store/types.js";

export const SCOPE = "social";
export const ACCESS_TOKEN_TTL_S = 60 * 60;
export const REFRESH_TOKEN_TTL_S = 60 * 60 * 24 * 30;
const CODE_TTL_S = 5 * 60;
const CONSENT_TTL_MS = 10 * 60_000;

/** What the consent page needs to finish an authorization; signed so it can't be altered in the browser. */
export interface PendingAuthorization {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state?: string;
  scopes: string[];
  resource: string;
  exp: number;
}

export const mcpResourceUrl = (config: Config) => `${config.publicUrl}/mcp`;

const normalize = (u: string) => u.replace(/#.*$/, "").replace(/\/$/, "");

function hmac(config: Config, purpose: string, value: string) {
  return createHmac("sha256", config.tokenEncryptionKey).update(`${purpose}:${value}`).digest("base64url");
}

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function signPending(config: Config, p: PendingAuthorization): string {
  const body = Buffer.from(JSON.stringify(p)).toString("base64url");
  return `${body}.${hmac(config, "consent", body)}`;
}

export function readPending(config: Config, signed: string): PendingAuthorization {
  const [body, sig] = signed.split(".");
  if (!body || !sig || !safeEqual(sig, hmac(config, "consent", body))) throw new Error("Invalid sign-in request");
  const p = JSON.parse(Buffer.from(body, "base64url").toString()) as PendingAuthorization;
  if (p.exp < Date.now()) throw new Error("This sign-in request expired. Start again from Claude.");
  return p;
}

/** Ties the consent form to the signed-in browser so another site can't submit it. */
export function csrfToken(config: Config, sessionKey: string, pending: string): string {
  return hmac(config, "csrf", `${sha256(sessionKey)}:${pending}`);
}

export function checkCsrf(config: Config, sessionKey: string, pending: string, token: string): boolean {
  return safeEqual(token, csrfToken(config, sessionKey, pending));
}

const newSecret = (prefix: string) => `${prefix}_${randomBytes(32).toString("base64url")}`;

/**
 * OAuth 2.1 authorization server for the MCP endpoint, so Claude can connect with a sign-in instead
 * of an API key. Supports dynamic client registration, PKCE (validated by the SDK), refresh-token
 * rotation and revocation. Tokens are opaque and stored only as sha256 hashes.
 */
export class SmpOAuthProvider implements OAuthServerProvider {
  constructor(
    private store: Store,
    private config: Config,
  ) {}

  get clientsStore(): OAuthRegisteredClientsStore {
    return {
      getClient: async (clientId) => (await this.store.getOAuthClient(clientId))?.info as OAuthClientInformationFull | undefined,
      registerClient: async (client) => {
        const full = { ...client, client_id: randomUUID(), client_id_issued_at: Math.floor(Date.now() / 1000) } as OAuthClientInformationFull;
        await this.store.createOAuthClient({ clientId: full.client_id, info: full, createdAt: new Date() });
        return full;
      },
    };
  }

  /** Sends the browser to the consent page, carrying the request in a signed parameter. */
  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    const resource = params.resource ? normalize(params.resource.href) : mcpResourceUrl(this.config);
    if (resource !== normalize(mcpResourceUrl(this.config))) {
      const u = new URL(params.redirectUri);
      u.searchParams.set("error", "invalid_target");
      u.searchParams.set("error_description", "Unknown resource");
      if (params.state) u.searchParams.set("state", params.state);
      res.redirect(u.href);
      return;
    }
    const pending = signPending(this.config, {
      clientId: client.client_id,
      redirectUri: params.redirectUri,
      codeChallenge: params.codeChallenge,
      state: params.state,
      scopes: params.scopes?.length ? params.scopes : [SCOPE],
      resource,
      exp: Date.now() + CONSENT_TTL_MS,
    });
    res.redirect(`${this.config.publicUrl}/oauth/consent?request=${encodeURIComponent(pending)}`);
  }

  /** Called by the consent page after the user approves. Returns the URL to send the browser to. */
  async approve(pending: PendingAuthorization, workspaceId: string): Promise<string> {
    const code = newSecret("smpc");
    await this.store.createOAuthCode({
      codeHash: sha256(code),
      clientId: pending.clientId,
      workspaceId,
      codeChallenge: pending.codeChallenge,
      redirectUri: pending.redirectUri,
      scopes: pending.scopes,
      resource: pending.resource,
      expiresAt: new Date(Date.now() + CODE_TTL_S * 1000),
    });
    const u = new URL(pending.redirectUri);
    u.searchParams.set("code", code);
    if (pending.state) u.searchParams.set("state", pending.state);
    return u.href;
  }

  deny(pending: PendingAuthorization): string {
    const u = new URL(pending.redirectUri);
    u.searchParams.set("error", "access_denied");
    u.searchParams.set("error_description", "The user declined access");
    if (pending.state) u.searchParams.set("state", pending.state);
    return u.href;
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, authorizationCode: string): Promise<string> {
    const code = await this.store.getOAuthCode(sha256(authorizationCode));
    if (!code || code.clientId !== client.client_id || code.expiresAt.getTime() < Date.now()) {
      throw new InvalidGrantError("Invalid or expired authorization code");
    }
    return code.codeChallenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
    resource?: URL,
  ): Promise<OAuthTokens> {
    const code = await this.store.takeOAuthCode(sha256(authorizationCode));
    if (!code || code.clientId !== client.client_id || code.expiresAt.getTime() < Date.now()) {
      throw new InvalidGrantError("Invalid or expired authorization code");
    }
    if (redirectUri && redirectUri !== code.redirectUri) throw new InvalidGrantError("redirect_uri does not match");
    if (resource && normalize(resource.href) !== code.resource) throw new InvalidTargetError("resource does not match");
    return this.issue(code.clientId, code.workspaceId, code.scopes, code.resource);
  }

  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string, scopes?: string[], resource?: URL): Promise<OAuthTokens> {
    const hash = sha256(refreshToken);
    const t = await this.store.getOAuthToken(hash);
    if (!t || t.kind !== "refresh" || t.revoked || t.clientId !== client.client_id || t.expiresAt.getTime() < Date.now()) {
      throw new InvalidGrantError("Invalid or expired refresh token");
    }
    if (resource && normalize(resource.href) !== t.resource) throw new InvalidTargetError("resource does not match");
    const granted = scopes?.length ? scopes.filter((s) => t.scopes.includes(s)) : t.scopes;
    // Rotate: each refresh token works once.
    await this.store.revokeOAuthToken(hash);
    return this.issue(t.clientId, t.workspaceId, granted, t.resource);
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const t = await this.store.getOAuthToken(sha256(token));
    if (!t || t.kind !== "access" || t.revoked || t.expiresAt.getTime() < Date.now()) {
      throw new InvalidTokenError("Invalid or expired access token");
    }
    return {
      token,
      clientId: t.clientId,
      scopes: t.scopes,
      expiresAt: Math.floor(t.expiresAt.getTime() / 1000),
      resource: new URL(t.resource),
      extra: { workspaceId: t.workspaceId },
    };
  }

  async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    const hash = sha256(request.token);
    const t = await this.store.getOAuthToken(hash);
    if (t && t.clientId === client.client_id) await this.store.revokeOAuthToken(hash);
  }

  private async issue(clientId: string, workspaceId: string, scopes: string[], resource: string): Promise<OAuthTokens> {
    const access = newSecret("smpa");
    const refresh = newSecret("smpr");
    const now = Date.now();
    const base = { clientId, workspaceId, scopes, resource, revoked: false, createdAt: new Date(now) } satisfies Partial<OAuthToken>;
    await this.store.createOAuthToken({ ...base, tokenHash: sha256(access), kind: "access", expiresAt: new Date(now + ACCESS_TOKEN_TTL_S * 1000) });
    await this.store.createOAuthToken({ ...base, tokenHash: sha256(refresh), kind: "refresh", expiresAt: new Date(now + REFRESH_TOKEN_TTL_S * 1000) });
    return { access_token: access, token_type: "bearer", expires_in: ACCESS_TOKEN_TTL_S, refresh_token: refresh, scope: scopes.join(" ") };
  }
}
