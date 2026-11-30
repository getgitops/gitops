import crypto from 'crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACCESS_TOKEN_TTL_MS,
  OAuthService,
  OAuthTokenError,
  REFRESH_TOKEN_TTL_MS,
} from './oauth.service';
import { ApiKeysService } from './apikeys.service';
import { OAuthRegistrationError, type OAuthClient } from '../domain/oauth.domain';
import type { ApiKeyView } from '../domain/entities';
import { RecordingEventBus } from '#lib/server/events/testing';

const RESOURCE = 'https://mcp.example.com/mcp';
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const VERIFIER = 'a'.repeat(64);
const CHALLENGE = crypto.createHash('sha256').update(VERIFIER).digest('base64url');

type Row = ApiKeyView & { keyHash: string; refreshHash: string | null };

/** In-memory ApiKeyRepository: just enough of it for the OAuth paths of ApiKeysService. */
function createKeyRepository() {
  const rows = new Map<string, Row>();
  return {
    rows,
    create: vi.fn(async (input: any) => {
      rows.set(input.id, {
        id: input.id,
        name: input.name,
        keyPrefix: input.keyPrefix,
        userId: input.userId,
        projectId: input.projectId,
        roleId: input.roleId,
        createdByUserId: input.createdByUserId,
        expiresAt: input.expiresAt,
        lastUsedAt: null,
        revokedAt: null,
        audience: input.audience,
        oauthClientId: input.oauthClientId ?? null,
        refreshExpiresAt: input.refreshExpiresAt ?? null,
        createdAt: new Date().toISOString(),
        keyHash: input.keyHash,
        refreshHash: input.refreshHash ?? null,
      });
    }),
    findByRefreshHash: vi.fn(async (hash: string) =>
      [...rows.values()].find((row) => row.refreshHash === hash),
    ),
    findByHashAny: vi.fn(async (hash: string) =>
      [...rows.values()].find((row) => row.keyHash === hash),
    ),
    findValidByHash: vi.fn(async (hash: string) => {
      const row = [...rows.values()].find((candidate) => candidate.keyHash === hash);
      return row && !row.revokedAt ? row : null;
    }),
    revokeAny: vi.fn(async (id: string) => {
      rows.get(id)!.revokedAt = new Date().toISOString();
    }),
    updateKeyMaterial: vi.fn(async (id: string, input: any) => {
      const row = rows.get(id)!;
      row.keyHash = input.keyHash;
      row.expiresAt = input.expiresAt;
      row.refreshHash = input.refreshHash ?? row.refreshHash;
      row.refreshExpiresAt = input.refreshExpiresAt ?? row.refreshExpiresAt;
    }),
  };
}

function setup(options: { resources?: string[]; user?: any } = {}) {
  let now = Date.parse('2026-11-30T10:00:00.000Z');
  const keyRepository = createKeyRepository();
  const events = new RecordingEventBus();
  const user = { value: options.user ?? { disabled: false, status: 'active' } };
  const apiKeys = new ApiKeysService(keyRepository as any, undefined, undefined, events);
  const clients = new Map<string, OAuthClient>();
  const clientStore = {
    findByClientId: vi.fn(async (clientId: string) => clients.get(clientId) ?? null),
    create: vi.fn(async (input: any) => {
      const client = { ...input, createdAt: new Date(now).toISOString(), lastUsedAt: null };
      clients.set(input.clientId, client);
      return client as OAuthClient;
    }),
    touchLastUsed: vi.fn(async () => {}),
  };
  const service = new OAuthService({
    clients: clientStore,
    keys: apiKeys,
    users: { findById: vi.fn(async () => user.value) },
    secret: () => 'test-secret',
    resources: () => options.resources ?? [RESOURCE],
    now: () => now,
  });
  return {
    service,
    keyRepository,
    clientStore,
    events,
    user,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

async function registered(ctx: ReturnType<typeof setup>) {
  return ctx.service.register({ redirect_uris: [REDIRECT], client_name: 'Claude' });
}

function code(ctx: ReturnType<typeof setup>, client: OAuthClient, overrides: any = {}) {
  return ctx.service.issueCode({
    userId: 'user-1',
    clientId: client.clientId,
    redirectUri: REDIRECT,
    codeChallenge: CHALLENGE,
    resource: RESOURCE,
    ...overrides,
  });
}

function exchange(
  ctx: ReturnType<typeof setup>,
  client: OAuthClient,
  authCode: string,
  extra = {},
) {
  return ctx.service.exchangeCode({
    code: authCode,
    redirectUri: REDIRECT,
    clientId: client.clientId,
    codeVerifier: VERIFIER,
    ...extra,
  });
}

async function rejection(promise: Promise<unknown>): Promise<OAuthTokenError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(OAuthTokenError);
    return error as OAuthTokenError;
  }
  throw new Error('expected a rejection');
}

describe('OAuthService registration', () => {
  const service = () => setup().service;

  it('registers a public client with a goc_ id and the default name', async () => {
    const client = await service().register({ redirect_uris: [REDIRECT] });
    expect(client.clientId).toMatch(/^goc_[0-9a-f]{32}$/);
    expect(client.clientName).toBe('MCP client');
  });

  it('accepts http only on loopback', async () => {
    for (const host of ['localhost', '127.0.0.1', '[::1]']) {
      await expect(
        service().register({ redirect_uris: [`http://${host}:8080/cb`] }),
      ).resolves.toBeDefined();
    }
    await expect(
      service().register({ redirect_uris: ['http://example.com/cb'] }),
    ).rejects.toMatchObject({ code: 'invalid_redirect_uri' });
  });

  it.each([
    ['a fragment', { redirect_uris: ['https://example.com/cb#x'] }, 'invalid_redirect_uri'],
    ['no redirect_uris', {}, 'invalid_redirect_uri'],
    ['an empty list', { redirect_uris: [] }, 'invalid_redirect_uri'],
    [
      'more than 5 URIs',
      { redirect_uris: Array.from({ length: 6 }, (_, i) => `https://example.com/${i}`) },
      'invalid_redirect_uri',
    ],
    ['a non-URL', { redirect_uris: ['nope'] }, 'invalid_redirect_uri'],
    [
      'a confidential auth method',
      { redirect_uris: [REDIRECT], token_endpoint_auth_method: 'client_secret_basic' },
      'invalid_client_metadata',
    ],
    [
      'a long name',
      { redirect_uris: [REDIRECT], client_name: 'x'.repeat(101) },
      'invalid_client_metadata',
    ],
  ])('rejects %s', async (_label, body, code) => {
    const error = await service()
      .register(body)
      .catch((e) => e);
    expect(error).toBeInstanceOf(OAuthRegistrationError);
    expect(error.code).toBe(code);
  });

  it('trims the name and accepts auth method none', async () => {
    const client = await service().register({
      redirect_uris: [REDIRECT],
      client_name: '  Claude  ',
      token_endpoint_auth_method: 'none',
    });
    expect(client.clientName).toBe('Claude');
  });
});

describe('OAuthService authorize request', () => {
  let ctx: ReturnType<typeof setup>;
  let client: OAuthClient;
  const base = () => ({
    response_type: 'code',
    client_id: client.clientId,
    redirect_uri: REDIRECT,
    code_challenge: CHALLENGE,
    code_challenge_method: 'S256',
    state: 'xyz',
  });

  beforeEach(async () => {
    ctx = setup();
    client = await registered(ctx);
  });

  it('accepts a valid request and defaults the resource to the first allowed', async () => {
    const result = await ctx.service.validateAuthorizeRequest(base());
    expect(result).toMatchObject({ ok: true, resource: RESOURCE, state: 'xyz' });
  });

  it('shows a page, never redirects, for an unknown client or another redirect_uri', async () => {
    await expect(
      ctx.service.validateAuthorizeRequest({ ...base(), client_id: 'goc_nope' }),
    ).resolves.toMatchObject({ ok: false, kind: 'page' });
    await expect(
      ctx.service.validateAuthorizeRequest({ ...base(), redirect_uri: 'https://evil.example/cb' }),
    ).resolves.toMatchObject({ ok: false, kind: 'page' });
  });

  it.each([
    ['response_type', { response_type: 'token' }, 'unsupported_response_type'],
    ['PKCE method', { code_challenge_method: 'plain' }, 'invalid_request'],
    ['missing challenge', { code_challenge: undefined }, 'invalid_request'],
    ['scope', { scope: 'mcp admin' }, 'invalid_scope'],
    ['resource', { resource: 'https://other.example/mcp' }, 'invalid_target'],
  ])('redirects the error for a bad %s', async (_label, patch, error) => {
    const result = await ctx.service.validateAuthorizeRequest({ ...base(), ...patch });
    expect(result).toMatchObject({ ok: false, kind: 'redirect', redirectUri: REDIRECT, error });
  });

  it('accepts the resource with a trailing slash', async () => {
    await expect(
      ctx.service.validateAuthorizeRequest({ ...base(), resource: `${RESOURCE}/`, scope: 'mcp' }),
    ).resolves.toMatchObject({ ok: true, resource: RESOURCE });
  });
});

describe('OAuthService authorization_code', () => {
  let ctx: ReturnType<typeof setup>;
  let client: OAuthClient;

  beforeEach(async () => {
    ctx = setup();
    client = await registered(ctx);
  });

  it('exchanges a code for an mcp key with a refresh token', async () => {
    const response = await exchange(ctx, client, code(ctx, client), { resource: RESOURCE });

    expect(response).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'mcp' });
    expect(response.access_token).toMatch(/^gvs_/);
    expect(response.refresh_token).toMatch(/^gvr_/);

    const [row] = [...ctx.keyRepository.rows.values()];
    expect(row).toMatchObject({
      audience: 'mcp',
      userId: 'user-1',
      projectId: null,
      name: 'Claude (OAuth)',
      oauthClientId: client.clientId,
    });
    expect(row.expiresAt).toBe(
      new Date(Date.parse('2026-11-30T10:00:00.000Z') + ACCESS_TOKEN_TTL_MS).toISOString(),
    );
    expect(row.refreshExpiresAt).toBe(
      new Date(Date.parse('2026-11-30T10:00:00.000Z') + REFRESH_TOKEN_TTL_MS).toISOString(),
    );
    // only the hash of the refresh token is stored
    expect(row.refreshHash).not.toContain('gvr_');
    expect(ctx.events.types()).toContain('api_key.created');
    expect(ctx.clientStore.touchLastUsed).toHaveBeenCalledTimes(1);
  });

  it('rejects a wrong PKCE verifier', async () => {
    const error = await rejection(
      exchange(ctx, client, code(ctx, client), { codeVerifier: 'b'.repeat(64) }),
    );
    expect(error).toMatchObject({ code: 'invalid_grant', status: 400 });
    expect(ctx.keyRepository.rows.size).toBe(0);
  });

  it('rejects an expired code', async () => {
    const authCode = code(ctx, client);
    ctx.advance(61_000);
    expect((await rejection(exchange(ctx, client, authCode))).code).toBe('invalid_grant');
  });

  it('rejects a tampered code', async () => {
    const authCode = code(ctx, client);
    const tampered = `${authCode.slice(0, -2)}xx`;
    expect((await rejection(exchange(ctx, client, tampered))).code).toBe('invalid_grant');
  });

  it('rejects a reused code', async () => {
    const authCode = code(ctx, client);
    await exchange(ctx, client, authCode);
    const error = await rejection(exchange(ctx, client, authCode));
    expect(error.code).toBe('invalid_grant');
    expect(ctx.keyRepository.rows.size).toBe(1);
  });

  it('rejects another redirect_uri', async () => {
    const error = await rejection(
      exchange(ctx, client, code(ctx, client), { redirectUri: 'https://evil.example/cb' }),
    );
    expect(error.code).toBe('invalid_grant');
  });

  it('rejects a resource that does not match the code, or is no longer allowed', async () => {
    const mismatch = await rejection(
      exchange(ctx, client, code(ctx, client), { resource: 'https://other.example/mcp' }),
    );
    expect(mismatch.code).toBe('invalid_grant');

    const stale = await rejection(
      exchange(ctx, client, code(ctx, client, { resource: 'https://old.example/mcp' })),
    );
    expect(stale.code).toBe('invalid_grant');
  });

  it('rejects a code issued to another client', async () => {
    const other = await registered(ctx);
    const error = await rejection(exchange(ctx, other, code(ctx, client)));
    expect(error.code).toBe('invalid_grant');
  });

  it('answers invalid_client (401) for an unknown client and invalid_request when incomplete', async () => {
    const unknown = await rejection(
      ctx.service.exchangeCode({
        code: 'x',
        redirectUri: REDIRECT,
        clientId: 'goc_nope',
        codeVerifier: VERIFIER,
      }),
    );
    expect(unknown).toMatchObject({ code: 'invalid_client', status: 401 });
    const incomplete = await rejection(ctx.service.exchangeCode({ code: 'x' }));
    expect(incomplete.code).toBe('invalid_request');
  });

  it.each([
    ['disabled', { disabled: true, status: 'active' }],
    ['invited', { disabled: false, status: 'invited' }],
    ['missing', null],
  ])('rejects a %s user', async (_label, user) => {
    ctx.user.value = user;
    const error = await rejection(exchange(ctx, client, code(ctx, client)));
    expect(error.code).toBe('invalid_grant');
    expect(ctx.keyRepository.rows.size).toBe(0);
  });
});

describe('OAuthService refresh and revoke', () => {
  let ctx: ReturnType<typeof setup>;
  let client: OAuthClient;
  let tokens: Awaited<ReturnType<OAuthService['exchangeCode']>>;

  beforeEach(async () => {
    ctx = setup();
    client = await registered(ctx);
    tokens = await exchange(ctx, client, code(ctx, client));
  });

  it('rotates both tokens with one write, and the old refresh token stops working', async () => {
    ctx.advance(30 * 60 * 1000);
    const next = await ctx.service.refresh({
      refreshToken: tokens.refresh_token,
      clientId: client.clientId,
    });

    expect(next.access_token).not.toBe(tokens.access_token);
    expect(next.refresh_token).not.toBe(tokens.refresh_token);
    expect(ctx.keyRepository.updateKeyMaterial).toHaveBeenCalledTimes(1);
    expect(ctx.keyRepository.rows.size).toBe(1);

    const [row] = [...ctx.keyRepository.rows.values()];
    expect(Date.parse(row.expiresAt!)).toBe(Date.parse('2026-11-30T11:30:00.000Z'));
    expect(Date.parse(row.refreshExpiresAt!)).toBe(
      Date.parse('2026-11-30T10:30:00.000Z') + REFRESH_TOKEN_TTL_MS,
    );

    const reused = await rejection(
      ctx.service.refresh({ refreshToken: tokens.refresh_token, clientId: client.clientId }),
    );
    expect(reused.code).toBe('invalid_grant');
  });

  it('fails for a revoked key', async () => {
    await ctx.service.revoke(tokens.access_token);
    const error = await rejection(
      ctx.service.refresh({ refreshToken: tokens.refresh_token, clientId: client.clientId }),
    );
    expect(error.code).toBe('invalid_grant');
  });

  it('fails for another client_id', async () => {
    const other = await registered(ctx);
    const error = await rejection(
      ctx.service.refresh({ refreshToken: tokens.refresh_token, clientId: other.clientId }),
    );
    expect(error.code).toBe('invalid_grant');
  });

  it('fails when the refresh window is over', async () => {
    ctx.advance(REFRESH_TOKEN_TTL_MS + 1000);
    const error = await rejection(
      ctx.service.refresh({ refreshToken: tokens.refresh_token, clientId: client.clientId }),
    );
    expect(error.code).toBe('invalid_grant');
  });

  it('fails for a disabled user and an unknown refresh token', async () => {
    ctx.user.value = { disabled: true, status: 'active' };
    expect(
      (
        await rejection(
          ctx.service.refresh({ refreshToken: tokens.refresh_token, clientId: client.clientId }),
        )
      ).code,
    ).toBe('invalid_grant');
    expect(
      (
        await rejection(
          ctx.service.refresh({ refreshToken: 'gvr_unknown', clientId: client.clientId }),
        )
      ).code,
    ).toBe('invalid_grant');
  });

  it('revokes by access token or refresh token, once, and ignores unknown tokens', async () => {
    await ctx.service.revoke('gvs_unknown');
    await ctx.service.revoke('');
    expect(ctx.keyRepository.revokeAny).not.toHaveBeenCalled();

    await ctx.service.revoke(tokens.refresh_token);
    await ctx.service.revoke(tokens.access_token);
    expect(ctx.keyRepository.revokeAny).toHaveBeenCalledTimes(1);
    expect(ctx.events.types()).toEqual(['api_key.created', 'api_key.revoked']);
  });

  it('cannot regenerate an OAuth key', async () => {
    const apiKeys = new ApiKeysService(ctx.keyRepository as any);
    const [row] = [...ctx.keyRepository.rows.values()];
    (ctx.keyRepository as any).findById = vi.fn(async () => row);
    await expect(apiKeys.regenerateApiKey('user-1', row.id)).rejects.toThrow(
      /cannot be regenerated/,
    );
  });
});

describe('OAuthService enablement', () => {
  it('is disabled without resources', () => {
    expect(setup({ resources: [] }).service.isEnabled()).toBe(false);
    expect(setup().service.isEnabled()).toBe(true);
  });
});
