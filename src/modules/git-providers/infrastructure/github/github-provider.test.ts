import { generateKeyPairSync, verify } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { GitProviderError } from '../../domain/git-provider';
import type { EnabledGithubAppConfig } from '../../domain/github-app-config.domain';
import { GithubProvider } from './github-provider';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const config: EnabledGithubAppConfig = {
  enabled: true,
  appId: '777',
  slug: 'gitops',
  clientId: 'cid',
  clientSecret: 'csecret',
  privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  webhookSecret: 'wh',
  apiUrl: 'https://api.test',
  webUrl: 'https://web.test',
};
const NOW = Date.parse('2026-12-02T10:00:00Z');

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;

function json(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  });
}

function setup(handler: Handler) {
  const state = { now: NOW };
  const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) =>
    handler(String(url), init ?? {}),
  );
  const sleep = vi.fn(async () => {});
  const provider = new GithubProvider(config, {
    fetch: fetchMock as unknown as typeof fetch,
    now: () => state.now,
    sleep,
  });
  return { provider, fetchMock, sleep, state };
}

function repo(id: number) {
  return {
    id,
    full_name: `acme/r${id}`,
    name: `r${id}`,
    owner: { login: 'acme' },
    default_branch: 'main',
    private: true,
    archived: false,
    html_url: `https://github.com/acme/r${id}`,
  };
}

const tokenResponse = (expiresAt: number, token = 'ghs_tok') =>
  json({ token, expires_at: new Date(expiresAt).toISOString() }, { status: 201 });

describe('app JWT', () => {
  it('is RS256 with the expected claims and verifies with the public key', () => {
    const { provider } = setup(() => json({}));
    const [header, payload, signature] = provider.appJwt().split('.');
    expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual({
      alg: 'RS256',
      typ: 'JWT',
    });
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
    expect(claims).toEqual({ iat: NOW / 1000 - 60, exp: NOW / 1000 + 540, iss: '777' });
    expect(
      verify(
        'RSA-SHA256',
        Buffer.from(`${header}.${payload}`),
        publicKey,
        Buffer.from(signature, 'base64url'),
      ),
    ).toBe(true);
  });

  it('is reused until it has less than a minute left', () => {
    const { provider, state } = setup(() => json({}));
    const first = provider.appJwt();
    state.now += 400_000;
    expect(provider.appJwt()).toBe(first);
    state.now += 100_000;
    expect(provider.appJwt()).not.toBe(first);
  });
});

describe('installation tokens', () => {
  function tokenProvider() {
    let tokenCalls = 0;
    const ctx = setup((url) => {
      if (url.endsWith('/access_tokens')) {
        tokenCalls++;
        return tokenResponse(ctx.state.now + 3_600_000, `tok-${tokenCalls}`);
      }
      return json({ total_count: 0, repositories: [] });
    });
    return { ...ctx, tokenCalls: () => tokenCalls };
  }

  it('is cached between calls and renewed close to expiry', async () => {
    const { provider, state, tokenCalls } = tokenProvider();
    await provider.listRepositories('1');
    await provider.listRepositories('1');
    expect(tokenCalls()).toBe(1);
    state.now += 3_600_000 - 4 * 60_000; // 4 min left: inside the 5 min margin
    await provider.listRepositories('1');
    expect(tokenCalls()).toBe(2);
  });

  it('drops expired entries when storing a new token', async () => {
    const { provider, state } = tokenProvider();
    await provider.listRepositories('1');
    await provider.listRepositories('2');
    state.now += 3_600_000;
    await provider.listRepositories('3');
    expect((provider as unknown as { tokens: Map<string, unknown> }).tokens.size).toBe(1);
  });

  it('caches per installation', async () => {
    const { provider, tokenCalls } = tokenProvider();
    await provider.listRepositories('1');
    await provider.listRepositories('2');
    expect(tokenCalls()).toBe(2);
  });

  it('scopes clone tokens to one repository with contents read, cached per repository', async () => {
    const bodies: unknown[] = [];
    const { provider } = setup((url, init) => {
      if (url.endsWith('/access_tokens')) {
        bodies.push(JSON.parse(String(init.body)));
        return tokenResponse(NOW + 3_600_000);
      }
      return json({ ...repo(42), clone_url: 'https://github.com/acme/r42.git' });
    });
    const creds = await provider.cloneCredentials('1', '42');
    await provider.cloneCredentials('1', '42');
    await provider.cloneCredentials('1', '43');
    expect(bodies).toEqual([
      { repository_ids: [42], permissions: { contents: 'read' } },
      { repository_ids: [43], permissions: { contents: 'read' } },
    ]);
    expect(creds).toEqual({
      username: 'x-access-token',
      password: 'ghs_tok',
      expiresAt: new Date(NOW + 3_600_000).toISOString(),
      cloneUrl: 'https://github.com/acme/r42.git',
    });
  });
});

describe('getInstallation and listRepositories', () => {
  it('maps the account and sends the standard headers', async () => {
    const { provider, fetchMock } = setup(() =>
      json({
        id: 9,
        account: { login: 'acme', type: 'Organization' },
        repository_selection: 'all',
      }),
    );
    expect(await provider.getInstallation('9')).toEqual({
      externalId: '9',
      login: 'acme',
      type: 'organization',
      repositorySelection: 'all',
    });
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.headers).toMatchObject({
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'getgitops',
      Authorization: expect.stringMatching(/^Bearer .+\..+\..+$/),
    });
  });

  it('follows the Link header across pages', async () => {
    const { provider } = setup((url) => {
      if (url.endsWith('/access_tokens')) return tokenResponse(NOW + 3_600_000);
      if (url.includes('page=2')) return json({ total_count: 3, repositories: [repo(3)] });
      return json(
        { total_count: 3, repositories: [repo(1), repo(2)] },
        {
          headers: {
            link: '<https://api.test/installation/repositories?per_page=100&page=2>; rel="next"',
          },
        },
      );
    });
    const repos = await provider.listRepositories('1');
    expect(repos.map((r) => r.externalId)).toEqual(['1', '2', '3']);
    expect(repos[0]).toMatchObject({ fullName: 'acme/r1', owner: 'acme', defaultBranch: 'main' });
  });

  it('falls back to total_count when there is no Link header', async () => {
    const { provider } = setup((url) => {
      if (url.endsWith('/access_tokens')) return tokenResponse(NOW + 3_600_000);
      if (url.includes('page=2')) return json({ total_count: 3, repositories: [repo(3)] });
      return json({ total_count: 3, repositories: [repo(1), repo(2)] });
    });
    expect((await provider.listRepositories('1')).length).toBe(3);
  });
});

describe('errors and retries', () => {
  it('waits and retries a short rate limit', async () => {
    let calls = 0;
    const { provider, sleep } = setup(() =>
      ++calls === 1
        ? new Response('limited', { status: 403, headers: { 'retry-after': '3' } })
        : json({ id: 1, account: { login: 'a', type: 'User' }, repository_selection: 'selected' }),
    );
    expect((await provider.getInstallation('1')).type).toBe('user');
    expect(sleep).toHaveBeenCalledWith(3000);
  });

  it('uses x-ratelimit-reset when the remaining quota is 0', async () => {
    let calls = 0;
    const { provider, sleep } = setup(() =>
      ++calls === 1
        ? new Response('', {
            status: 403,
            headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(NOW / 1000 + 5) },
          })
        : json({ id: 1, account: { login: 'a', type: 'User' }, repository_selection: 'all' }),
    );
    await provider.getInstallation('1');
    expect(sleep).toHaveBeenCalledWith(5000);
  });

  it('fails with rate_limited when the wait is too long or retries run out', async () => {
    const long = setup(() => new Response('', { status: 429, headers: { 'retry-after': '60' } }));
    await expect(long.provider.getInstallation('1')).rejects.toMatchObject({
      code: 'rate_limited',
    });
    expect(long.fetchMock).toHaveBeenCalledTimes(1);

    const short = setup(() => new Response('', { status: 429, headers: { 'retry-after': '1' } }));
    await expect(short.provider.getInstallation('1')).rejects.toMatchObject({
      code: 'rate_limited',
    });
    expect(short.fetchMock).toHaveBeenCalledTimes(3);
  });

  it('retries 5xx and network errors twice, then fails with short codes', async () => {
    const server = setup(() => new Response('boom secret detail', { status: 502 }));
    const error = await server.provider.getInstallation('1').catch((e) => e);
    expect(error).toBeInstanceOf(GitProviderError);
    expect(error.code).toBe('provider_error');
    expect(error.message).toBe('provider_error');
    expect(server.fetchMock).toHaveBeenCalledTimes(3);

    const network = setup(() => {
      throw new TypeError('fetch failed');
    });
    await expect(network.provider.getInstallation('1')).rejects.toMatchObject({
      code: 'network_error',
    });
    expect(network.fetchMock).toHaveBeenCalledTimes(3);
  });

  it('recovers from a transient 5xx', async () => {
    let calls = 0;
    const { provider } = setup(() =>
      ++calls === 1
        ? new Response('', { status: 503 })
        : json({ id: 1, account: { login: 'a', type: 'User' }, repository_selection: 'all' }),
    );
    await expect(provider.getInstallation('1')).resolves.toBeTruthy();
  });

  it('maps 401, 403 and 404', async () => {
    const status = (code: number) =>
      setup(() => new Response('', { status: code })).provider.getInstallation('1');
    await expect(status(401)).rejects.toMatchObject({ code: 'unauthorized' });
    await expect(status(403)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(status(404)).rejects.toMatchObject({ code: 'installation_not_found' });
    await expect(status(422)).rejects.toMatchObject({ code: 'provider_error' });
  });

  it('uses not_found for a missing repository', async () => {
    const { provider } = setup((url) =>
      url.endsWith('/access_tokens')
        ? tokenResponse(NOW + 3_600_000)
        : new Response('', { status: 404 }),
    );
    await expect(provider.cloneCredentials('1', '42')).rejects.toMatchObject({ code: 'not_found' });
    await expect(provider.cloneCredentials('1', 'abc')).rejects.toMatchObject({
      code: 'not_found',
    });
  });
});

describe('userCanAccessInstallation', () => {
  function userProvider(options: { exchange?: Response; pages?: Record<string, Response> } = {}) {
    const seen: { url: string; init: RequestInit }[] = [];
    const ctx = setup((url, init) => {
      seen.push({ url, init });
      if (url === 'https://web.test/login/oauth/access_token') {
        return options.exchange ?? json({ access_token: 'ghu_user' });
      }
      return options.pages?.[url] ?? json({ total_count: 0, installations: [] });
    });
    return { ...ctx, seen };
  }

  it('is true when the installation is among the user installations, exchanging the code', async () => {
    const { provider, seen } = userProvider({
      pages: {
        'https://api.test/user/installations?per_page=100': json({
          total_count: 1,
          installations: [{ id: 5 }],
        }),
      },
    });
    expect(await provider.userCanAccessInstallation('the-code', '5')).toBe(true);
    expect(JSON.parse(String(seen[0].init.body))).toEqual({
      client_id: 'cid',
      client_secret: 'csecret',
      code: 'the-code',
    });
    expect(seen[0].init.headers).toEqual({
      Accept: 'application/json',
      'User-Agent': 'getgitops',
      'Content-Type': 'application/json',
    });
    expect((seen[1].init.headers as Record<string, string>).Authorization).toBe('Bearer ghu_user');
  });

  it('is false when the installation is not listed', async () => {
    const { provider } = userProvider({
      pages: {
        'https://api.test/user/installations?per_page=100': json({
          total_count: 1,
          installations: [{ id: 6 }],
        }),
      },
    });
    expect(await provider.userCanAccessInstallation('c', '5')).toBe(false);
  });

  it('paginates the user installations', async () => {
    const { provider } = userProvider({
      pages: {
        'https://api.test/user/installations?per_page=100': json(
          { total_count: 2, installations: [{ id: 1 }] },
          {
            headers: {
              link: '<https://api.test/user/installations?per_page=100&page=2>; rel="next"',
            },
          },
        ),
        'https://api.test/user/installations?per_page=100&page=2': json({
          total_count: 2,
          installations: [{ id: 5 }],
        }),
      },
    });
    expect(await provider.userCanAccessInstallation('c', '5')).toBe(true);
  });

  it('is false for a rejected code (bad, expired or reused)', async () => {
    const { provider, fetchMock } = userProvider({
      exchange: json({ error: 'bad_verification_code' }),
    });
    expect(await provider.userCanAccessInstallation('bad', '5')).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('throws when the provider cannot be reached, so "no" differs from "could not check"', async () => {
    const { provider } = userProvider({ exchange: new Response('', { status: 500 }) });
    await expect(provider.userCanAccessInstallation('c', '5')).rejects.toMatchObject({
      code: 'provider_error',
    });
  });
});
