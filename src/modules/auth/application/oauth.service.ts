import crypto from 'crypto';
import {
  generateClientId,
  normalizeResource,
  OAUTH_SCOPE,
  validateRegistration,
  verifyPkceS256,
  type OAuthClient,
} from '../domain/oauth.domain';
import type { ApiKeyView } from '../domain/entities';
import type { OAuthKeyResult } from './apikeys.service';
import { signToken, verifySignedToken } from '#lib/server/infra/tokens';

/** ADR 0006: GitOps as an OAuth 2.1 Authorization Server for the MCP connector of Claude.ai. */

export const ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000;
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const AUTHORIZATION_CODE_TTL_MS = 60 * 1000;
const CODE_PURPOSE = 'oauth-code';

type ClientStore = {
  findByClientId(clientId: string): Promise<OAuthClient | null>;
  create(input: {
    id: string;
    clientId: string;
    clientName: string;
    redirectUris: string[];
  }): Promise<OAuthClient>;
  touchLastUsed(id: string): Promise<void>;
};

type KeyStore = {
  createOAuthApiKey(input: {
    userId: string;
    oauthClientId: string;
    name: string;
    expiresAt: string;
    refreshExpiresAt: string;
  }): Promise<OAuthKeyResult>;
  findOAuthKeyByRefreshToken(refreshToken: string): Promise<ApiKeyView | null>;
  rotateOAuthKey(
    existing: ApiKeyView,
    input: { expiresAt: string; refreshExpiresAt: string },
  ): Promise<OAuthKeyResult>;
  revokeOAuthToken(token: string): Promise<void>;
};

type UserLookup = {
  findById(id: string): Promise<{ disabled?: boolean; status?: string } | null>;
};

export type OAuthServiceDeps = {
  clients: ClientStore;
  keys: KeyStore;
  users: UserLookup;
  /** Server secret the authorization codes are signed with (the one that signs sessions). */
  secret: () => string;
  /** Allowed MCP resource URLs (`MCP_OAUTH_RESOURCES`); empty means OAuth is disabled. */
  resources: () => string[];
  now?: () => number;
};

export type TokenErrorCode =
  'invalid_request' | 'invalid_grant' | 'invalid_client' | 'unsupported_grant_type';

/** RFC 6749 error of the token endpoint; `invalid_client` is a 401, the rest a 400. */
export class OAuthTokenError extends Error {
  constructor(
    readonly code: TokenErrorCode,
    description: string,
  ) {
    super(description);
  }

  get status(): number {
    return this.code === 'invalid_client' ? 401 : 400;
  }
}

export type AuthorizeParams = {
  response_type?: string | null;
  client_id?: string | null;
  redirect_uri?: string | null;
  code_challenge?: string | null;
  code_challenge_method?: string | null;
  state?: string | null;
  resource?: string | null;
  scope?: string | null;
};

export type AuthorizeRequest = {
  client: OAuthClient;
  redirectUri: string;
  codeChallenge: string;
  resource: string;
  state: string | null;
};

export type AuthorizeValidation =
  /** The client or the redirect URI cannot be trusted: show an error page, never redirect. */
  | { ok: false; kind: 'page'; description: string }
  /** The redirect URI is trusted: send the error back to it. */
  | {
      ok: false;
      kind: 'redirect';
      redirectUri: string;
      error: string;
      description: string;
      state: string | null;
    }
  | ({ ok: true } & AuthorizeRequest);

export type TokenResponse = {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
};

type CodePayload = {
  userId: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  resource: string;
  jti: string;
};

export class OAuthService {
  /**
   * `jti` of the authorization codes already redeemed, with their expiry. Per process, like every
   * other in-memory guard: with several replicas a code could be redeemed once on each one within
   * its 60 seconds, still bound to its PKCE verifier. Expired entries are pruned on use.
   */
  private readonly usedCodes = new Map<string, number>();

  constructor(private readonly deps: OAuthServiceDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** OAuth is on only when `MCP_OAUTH_RESOURCES` lists at least one resource. */
  isEnabled(): boolean {
    return this.deps.resources().length > 0;
  }

  async register(body: unknown): Promise<OAuthClient> {
    const { clientName, redirectUris } = validateRegistration(body);
    return this.deps.clients.create({
      id: crypto.randomUUID(),
      clientId: generateClientId(),
      clientName,
      redirectUris,
    });
  }

  /** The allowed resource for a request: the one asked for, or the first configured; `null` if not allowed. */
  resolveResource(requested?: string | null): string | null {
    const allowed = this.deps.resources();
    if (!requested?.trim()) return allowed[0] ?? null;
    const wanted = normalizeResource(requested);
    return allowed.find((candidate) => candidate === wanted) ?? null;
  }

  async validateAuthorizeRequest(params: AuthorizeParams): Promise<AuthorizeValidation> {
    const clientId = params.client_id?.trim();
    const client = clientId ? await this.deps.clients.findByClientId(clientId) : null;
    if (!client) return { ok: false, kind: 'page', description: 'unknown_client' };

    const redirectUri = params.redirect_uri ?? '';
    if (!client.redirectUris.includes(redirectUri)) {
      return { ok: false, kind: 'page', description: 'invalid_redirect_uri' };
    }

    const state = params.state ?? null;
    const fail = (error: string, description: string): AuthorizeValidation => ({
      ok: false,
      kind: 'redirect',
      redirectUri,
      error,
      description,
      state,
    });

    if (params.response_type !== 'code') {
      return fail('unsupported_response_type', 'response_type must be "code"');
    }
    const codeChallenge = params.code_challenge ?? '';
    if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(codeChallenge)) {
      return fail('invalid_request', 'A valid code_challenge is required (PKCE)');
    }
    if (params.code_challenge_method !== 'S256') {
      return fail('invalid_request', 'code_challenge_method must be S256');
    }
    const scopes = (params.scope ?? '').split(/\s+/).filter(Boolean);
    if (scopes.some((scope) => scope !== OAUTH_SCOPE)) {
      return fail('invalid_scope', `The only supported scope is "${OAUTH_SCOPE}"`);
    }
    const resource = this.resolveResource(params.resource);
    if (!resource) return fail('invalid_target', 'The resource is not allowed');

    return { ok: true, client, redirectUri, codeChallenge, resource, state };
  }

  /** A signed, stateless, one-minute authorization code. Nothing is written to GitDB. */
  issueCode(input: Omit<CodePayload, 'jti'> & { jti?: string }): string {
    const payload: CodePayload = { ...input, jti: input.jti ?? crypto.randomUUID() };
    return signToken(CODE_PURPOSE, payload, {
      secret: this.deps.secret(),
      ttlMs: AUTHORIZATION_CODE_TTL_MS,
      now: this.now(),
    });
  }

  async exchangeCode(input: {
    code?: string | null;
    redirectUri?: string | null;
    clientId?: string | null;
    codeVerifier?: string | null;
    resource?: string | null;
  }): Promise<TokenResponse> {
    const { code, redirectUri, clientId, codeVerifier } = input;
    if (!code || !redirectUri || !clientId || !codeVerifier) {
      throw new OAuthTokenError(
        'invalid_request',
        'code, redirect_uri, client_id and code_verifier are required',
      );
    }
    const client = await this.requireClient(clientId);

    const payload = verifySignedToken<CodePayload>(CODE_PURPOSE, code, {
      secret: this.deps.secret(),
      now: this.now(),
    });
    if (!payload) throw new OAuthTokenError('invalid_grant', 'The code is invalid or expired');
    // single use: redeemed on the first presentation, whatever happens next
    if (!this.markUsed(payload.jti, payload.exp * 1000)) {
      throw new OAuthTokenError('invalid_grant', 'The code was already used');
    }

    if (payload.clientId !== client.clientId) {
      throw new OAuthTokenError('invalid_grant', 'The code was issued to another client');
    }
    if (payload.redirectUri !== redirectUri) {
      throw new OAuthTokenError('invalid_grant', 'redirect_uri does not match the authorization');
    }
    if (input.resource?.trim()) {
      if (normalizeResource(input.resource) !== payload.resource) {
        throw new OAuthTokenError('invalid_grant', 'resource does not match the authorization');
      }
    }
    if (this.resolveResource(payload.resource) === null) {
      throw new OAuthTokenError('invalid_grant', 'The resource is not allowed');
    }
    if (!verifyPkceS256(codeVerifier, payload.codeChallenge)) {
      throw new OAuthTokenError('invalid_grant', 'code_verifier does not match the challenge');
    }
    await this.requireActiveUser(payload.userId);

    const now = this.now();
    const result = await this.deps.keys.createOAuthApiKey({
      userId: payload.userId,
      oauthClientId: client.clientId,
      name: `${client.clientName} (OAuth)`,
      expiresAt: new Date(now + ACCESS_TOKEN_TTL_MS).toISOString(),
      refreshExpiresAt: new Date(now + REFRESH_TOKEN_TTL_MS).toISOString(),
    });
    await this.deps.clients.touchLastUsed(client.id);
    return tokenResponse(result);
  }

  async refresh(input: {
    refreshToken?: string | null;
    clientId?: string | null;
  }): Promise<TokenResponse> {
    const { refreshToken, clientId } = input;
    if (!refreshToken || !clientId) {
      throw new OAuthTokenError('invalid_request', 'refresh_token and client_id are required');
    }
    const client = await this.requireClient(clientId);

    const key = await this.deps.keys.findOAuthKeyByRefreshToken(refreshToken);
    const now = this.now();
    if (
      !key ||
      key.revokedAt ||
      !key.refreshExpiresAt ||
      Date.parse(key.refreshExpiresAt) <= now ||
      key.oauthClientId !== client.clientId
    ) {
      throw new OAuthTokenError('invalid_grant', 'The refresh token is invalid or expired');
    }
    if (!key.userId) throw new OAuthTokenError('invalid_grant', 'The grant is no longer valid');
    await this.requireActiveUser(key.userId);

    const result = await this.deps.keys.rotateOAuthKey(key, {
      expiresAt: new Date(now + ACCESS_TOKEN_TTL_MS).toISOString(),
      refreshExpiresAt: new Date(now + REFRESH_TOKEN_TTL_MS).toISOString(),
    });
    return tokenResponse(result);
  }

  /** RFC 7009: never reveals whether the token existed. */
  async revoke(token: string | null | undefined): Promise<void> {
    if (!token?.trim()) return;
    await this.deps.keys.revokeOAuthToken(token);
  }

  private async requireClient(clientId: string): Promise<OAuthClient> {
    const client = await this.deps.clients.findByClientId(clientId.trim());
    if (!client) throw new OAuthTokenError('invalid_client', 'Unknown client_id');
    return client;
  }

  private async requireActiveUser(userId: string): Promise<void> {
    const user = await this.deps.users.findById(userId);
    if (!user || user.disabled || user.status !== 'active') {
      throw new OAuthTokenError('invalid_grant', 'The user is no longer active');
    }
  }

  /** `false` when `jti` was already redeemed. */
  private markUsed(jti: string, expiresAtMs: number): boolean {
    const now = this.now();
    for (const [id, exp] of this.usedCodes) {
      if (exp <= now) this.usedCodes.delete(id);
    }
    if (this.usedCodes.has(jti)) return false;
    this.usedCodes.set(jti, expiresAtMs);
    return true;
  }
}

function tokenResponse(result: OAuthKeyResult): TokenResponse {
  return {
    access_token: result.token,
    token_type: 'Bearer',
    expires_in: ACCESS_TOKEN_TTL_MS / 1000,
    refresh_token: result.refreshToken,
    scope: OAUTH_SCOPE,
  };
}
