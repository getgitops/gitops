import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ enabled: true }));
const service = vi.hoisted(() => ({
  isEnabled: vi.fn(() => state.enabled),
  register: vi.fn(),
  exchangeCode: vi.fn(),
  refresh: vi.fn(),
  revoke: vi.fn(async () => {}),
}));

vi.mock('$app/env/private', () => ({ ORIGIN: undefined }));
vi.mock('#modules/auth', async () => {
  const { OAuthRegistrationError } = await import('#modules/auth/domain/oauth.domain');
  const { OAuthTokenError } = await import('#modules/auth/application/oauth.service');
  return { oauthService: service, OAuthRegistrationError, OAuthTokenError };
});

import { OAuthRegistrationError } from '#modules/auth/domain/oauth.domain';
import { OAuthTokenError } from '#modules/auth/application/oauth.service';
import {
  GET as metadata,
  OPTIONS as metadataOptions,
} from '../.well-known/oauth-authorization-server/+server';
import { POST as register } from './register/+server';
import { POST as token, OPTIONS as tokenOptions } from './token/+server';
import { POST as revoke } from './revoke/+server';
import { isCsrfForbidden } from '#lib/server/csrf';
import { isOAuthPublicPath } from '#lib/server/oauth/http';
import { safeReturnPath } from '#lib/server/return-to';

const ORIGIN = 'https://gitops.example.com';

function event(path: string, init: RequestInit = {}, address = '10.0.0.1') {
  const url = new URL(`${ORIGIN}${path}`);
  return {
    url,
    request: new Request(url, init),
    getClientAddress: () => address,
  } as any;
}

function form(path: string, body: Record<string, string>) {
  return event(path, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
  });
}

beforeEach(() => {
  state.enabled = true;
  vi.clearAllMocks();
});

describe('GET /.well-known/oauth-authorization-server', () => {
  it('publishes the RFC 8414 metadata for the public origin', async () => {
    const response = await metadata(event('/.well-known/oauth-authorization-server'));
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(await response.json()).toEqual({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/oauth/authorize`,
      token_endpoint: `${ORIGIN}/oauth/token`,
      registration_endpoint: `${ORIGIN}/oauth/register`,
      revocation_endpoint: `${ORIGIN}/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: ['mcp'],
    });
  });

  it('is 404 with OAuth disabled, like every other endpoint', async () => {
    state.enabled = false;
    expect((await metadata(event('/.well-known/oauth-authorization-server'))).status).toBe(404);
    expect((await metadataOptions()).status).toBe(404);
    expect((await register(event('/oauth/register', { method: 'POST' }))).status).toBe(404);
    expect((await token(form('/oauth/token', {}))).status).toBe(404);
    expect((await revoke(form('/oauth/revoke', { token: 'x' }))).status).toBe(404);
    expect(service.revoke).not.toHaveBeenCalled();
  });
});

describe('CORS and CSRF of the public endpoints', () => {
  it('answers OPTIONS with 204 and the allowed methods and headers', async () => {
    const response = await tokenOptions();
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(response.headers.get('access-control-allow-methods')).toContain('POST');
    expect(response.headers.get('access-control-allow-headers')).toBe(
      'Content-Type, Authorization',
    );
  });

  it('exempts only the three POST endpoints from the CSRF check', () => {
    const post = (path: string) => {
      const url = new URL(`${ORIGIN}${path}`);
      const request = new Request(url, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
      });
      return isCsrfForbidden(request, url);
    };
    for (const path of ['/oauth/register', '/oauth/token', '/oauth/revoke']) {
      expect(post(path)).toBe(false);
    }
    // the consent form uses the session cookie
    expect(post('/oauth/authorize')).toBe(true);
  });

  it('lets the four public paths through without a session, and not the consent page', () => {
    for (const path of [
      '/.well-known/oauth-authorization-server',
      '/oauth/register',
      '/oauth/token',
      '/oauth/revoke',
    ]) {
      expect(isOAuthPublicPath(path)).toBe(true);
    }
    expect(isOAuthPublicPath('/oauth/authorize')).toBe(false);
  });

  it('keeps the whole authorize query when it comes back after the login', () => {
    const path =
      '/oauth/authorize?response_type=code&client_id=goc_1&redirect_uri=https%3A%2F%2Fa.example%2Fcb&state=s';
    expect(safeReturnPath(path)).toBe(path);
    expect(safeReturnPath('/oauth/token')).toBeNull();
  });
});

describe('POST /oauth/register', () => {
  const json = (body: unknown, address?: string) =>
    event(
      '/oauth/register',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
      address,
    );

  it('answers 201 with the client', async () => {
    service.register.mockResolvedValue({
      clientId: 'goc_1',
      clientName: 'Claude',
      redirectUris: ['https://claude.ai/cb'],
      createdAt: '2026-11-30T10:00:00.000Z',
    });
    const response = await register(json({ redirect_uris: ['https://claude.ai/cb'] }));
    expect(response.status).toBe(201);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(await response.json()).toEqual({
      client_id: 'goc_1',
      client_id_issued_at: Date.parse('2026-11-30T10:00:00.000Z') / 1000,
      client_name: 'Claude',
      redirect_uris: ['https://claude.ai/cb'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    });
  });

  it('answers 400 with the OAuth error', async () => {
    service.register.mockRejectedValue(new OAuthRegistrationError('invalid_redirect_uri', 'nope'));
    const response = await register(json({}));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: 'invalid_redirect_uri',
      error_description: 'nope',
    });
  });

  it('answers 400 for a body that is not JSON', async () => {
    const response = await register(
      event('/oauth/register', {
        method: 'POST',
        body: 'x',
        headers: { 'content-type': 'text/plain' },
      }),
    );
    expect(response.status).toBe(400);
  });

  it('limits registrations per address to 20 per hour', async () => {
    service.register.mockResolvedValue({
      clientId: 'goc_1',
      clientName: 'c',
      redirectUris: [],
      createdAt: '2026-11-30T10:00:00.000Z',
    });
    const statuses: number[] = [];
    for (let i = 0; i < 21; i += 1) {
      statuses.push((await register(json({}, '10.9.9.9'))).status);
    }
    expect(statuses.slice(0, 20).every((status) => status === 201)).toBe(true);
    expect(statuses[20]).toBe(429);
  });
});

describe('POST /oauth/token', () => {
  it('exchanges an authorization code, with no-store', async () => {
    service.exchangeCode.mockResolvedValue({ access_token: 'gvs_a', token_type: 'Bearer' });
    const response = await token(
      form('/oauth/token', {
        grant_type: 'authorization_code',
        code: 'c',
        redirect_uri: 'https://claude.ai/cb',
        client_id: 'goc_1',
        code_verifier: 'v',
        resource: 'https://mcp.example.com/mcp',
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(service.exchangeCode).toHaveBeenCalledWith({
      code: 'c',
      redirectUri: 'https://claude.ai/cb',
      clientId: 'goc_1',
      codeVerifier: 'v',
      resource: 'https://mcp.example.com/mcp',
    });
  });

  it('accepts JSON for the refresh grant', async () => {
    service.refresh.mockResolvedValue({ access_token: 'gvs_b' });
    const response = await token(
      event('/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'refresh_token',
          refresh_token: 'gvr_x',
          client_id: 'goc_1',
        }),
      }),
    );
    expect(response.status).toBe(200);
    expect(service.refresh).toHaveBeenCalledWith({ refreshToken: 'gvr_x', clientId: 'goc_1' });
  });

  it('maps grant errors to 400 and invalid_client to 401', async () => {
    service.exchangeCode.mockRejectedValueOnce(new OAuthTokenError('invalid_grant', 'bad code'));
    const bad = await token(form('/oauth/token', { grant_type: 'authorization_code' }));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: 'invalid_grant', error_description: 'bad code' });

    service.refresh.mockRejectedValueOnce(
      new OAuthTokenError('invalid_client', 'Unknown client_id'),
    );
    const unknown = await token(form('/oauth/token', { grant_type: 'refresh_token' }));
    expect(unknown.status).toBe(401);
  });

  it('rejects unsupported grants and unreadable bodies', async () => {
    const grant = await token(form('/oauth/token', { grant_type: 'password' }));
    expect(grant.status).toBe(400);
    expect((await grant.json()).error).toBe('unsupported_grant_type');

    const empty = await token(event('/oauth/token', { method: 'POST' }));
    expect(empty.status).toBe(400);
    expect((await empty.json()).error).toBe('invalid_request');
  });
});

describe('POST /oauth/revoke', () => {
  it('always answers 200', async () => {
    expect((await revoke(form('/oauth/revoke', { token: 'gvs_x' }))).status).toBe(200);
    expect(service.revoke).toHaveBeenCalledWith('gvs_x');
    expect((await revoke(event('/oauth/revoke', { method: 'POST' }))).status).toBe(200);
  });
});
