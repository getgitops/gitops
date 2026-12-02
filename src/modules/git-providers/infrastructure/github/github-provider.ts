import { createPrivateKey, sign, type KeyObject } from 'node:crypto';
import {
  GitProviderError,
  type CloneCredentials,
  type GitProvider,
  type GitProviderErrorCode,
  type ProviderAccount,
  type ProviderRepository,
} from '../../domain/git-provider';
import type { EnabledGithubAppConfig } from '../../domain/github-app-config.domain';

const API_VERSION = '2022-11-28';
const JWT_BACKDATE_SECONDS = 60;
const JWT_LIFETIME_SECONDS = 9 * 60;
const JWT_MIN_REMAINING_SECONDS = 60;
const TOKEN_SAFETY_MS = 5 * 60 * 1000;
const MAX_RETRIES = 2;
const MAX_RATE_LIMIT_WAIT_MS = 10_000;
const MAX_PAGES = 1000;

export interface GithubProviderOptions {
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

interface RequestOptions {
  method?: string;
  /** Authorization header value (`Bearer …`) */
  authorization?: string;
  body?: unknown;
  /** plain JSON `Accept` and no API version header (OAuth endpoints on the web host) */
  oauth?: boolean;
  /** code used when the provider answers 404 */
  notFound?: GitProviderErrorCode;
}

interface CachedToken {
  token: string;
  expiresAt: number;
}

interface ApiRepository {
  id: number;
  full_name: string;
  name: string;
  owner: { login: string };
  default_branch: string;
  private: boolean;
  archived: boolean;
  html_url: string;
  clone_url?: string;
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function mapRepository(repo: ApiRepository): ProviderRepository {
  return {
    externalId: String(repo.id),
    fullName: repo.full_name,
    name: repo.name,
    owner: repo.owner.login,
    defaultBranch: repo.default_branch,
    private: repo.private,
    archived: repo.archived,
    htmlUrl: repo.html_url,
  };
}

function nextLink(header: string | null): string | null {
  if (!header) return null;
  for (const part of header.split(',')) {
    const match = part.match(/<([^>]+)>\s*;\s*rel="next"/);
    if (match) return match[1];
  }
  return null;
}

export class GithubProvider implements GitProvider {
  private readonly key: KeyObject;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private jwt: { token: string; exp: number } | null = null;
  private readonly tokens = new Map<string, CachedToken>();

  constructor(
    private readonly config: EnabledGithubAppConfig,
    options: GithubProviderOptions = {},
  ) {
    this.key = createPrivateKey(config.privateKey);
    this.fetchFn = options.fetch ?? ((...args) => fetch(...args));
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /** App JWT (RS256), reused while it has more than a minute left. */
  appJwt(): string {
    const nowSeconds = Math.floor(this.now() / 1000);
    if (this.jwt && this.jwt.exp - nowSeconds > JWT_MIN_REMAINING_SECONDS) return this.jwt.token;
    const exp = nowSeconds + JWT_LIFETIME_SECONDS;
    const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const payload = base64url(
      JSON.stringify({ iat: nowSeconds - JWT_BACKDATE_SECONDS, exp, iss: this.config.appId }),
    );
    const signature = sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), this.key);
    const token = `${header}.${payload}.${base64url(signature)}`;
    this.jwt = { token, exp };
    return token;
  }

  async getInstallation(externalId: string): Promise<ProviderAccount> {
    const res = await this.request(
      `${this.config.apiUrl}/app/installations/${encodeURIComponent(externalId)}`,
      { authorization: `Bearer ${this.appJwt()}`, notFound: 'installation_not_found' },
    );
    const data = (await res.json()) as {
      id: number;
      account: { login: string; type: string } | null;
      repository_selection: 'all' | 'selected';
    };
    if (!data.account) throw new GitProviderError('provider_error');
    return {
      externalId: String(data.id),
      login: data.account.login,
      type: data.account.type === 'Organization' ? 'organization' : 'user',
      repositorySelection: data.repository_selection === 'all' ? 'all' : 'selected',
    };
  }

  async listRepositories(installationExternalId: string): Promise<ProviderRepository[]> {
    const { token } = await this.installationToken(installationExternalId);
    const repositories: ProviderRepository[] = [];
    let url: string | null = `${this.config.apiUrl}/installation/repositories?per_page=100`;
    for (let page = 1; url && page <= MAX_PAGES; page++) {
      const res = await this.request(url, {
        authorization: `Bearer ${token}`,
        notFound: 'installation_not_found',
      });
      const data = (await res.json()) as { total_count: number; repositories: ApiRepository[] };
      repositories.push(...data.repositories.map(mapRepository));
      url = nextLink(res.headers.get('link'));
      if (!url && data.repositories.length > 0 && repositories.length < data.total_count) {
        url = `${this.config.apiUrl}/installation/repositories?per_page=100&page=${page + 1}`;
      }
    }
    return repositories;
  }

  async cloneCredentials(
    installationExternalId: string,
    repositoryExternalId: string,
  ): Promise<CloneCredentials> {
    if (!/^\d+$/.test(repositoryExternalId)) throw new GitProviderError('not_found');
    const { token, expiresAt } = await this.installationToken(
      installationExternalId,
      repositoryExternalId,
    );
    const res = await this.request(`${this.config.apiUrl}/repositories/${repositoryExternalId}`, {
      authorization: `Bearer ${token}`,
    });
    const repo = (await res.json()) as ApiRepository;
    return {
      username: 'x-access-token',
      password: token,
      expiresAt: new Date(expiresAt).toISOString(),
      cloneUrl: repo.clone_url ?? `${this.config.webUrl}/${repo.full_name}.git`,
    };
  }

  /**
   * An invalid, expired or reused `code` answers `false` (the user cannot prove access), while
   * transport and provider failures throw so callers can tell "no" from "could not check".
   */
  async userCanAccessInstallation(
    oauthCode: string,
    installationExternalId: string,
  ): Promise<boolean> {
    const exchange = await this.request(`${this.config.webUrl}/login/oauth/access_token`, {
      method: 'POST',
      oauth: true,
      body: {
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        code: oauthCode,
      },
    }).catch((error) => {
      if (error instanceof GitProviderError && ['unauthorized', 'forbidden'].includes(error.code)) {
        return null;
      }
      throw error;
    });
    if (!exchange) return false;
    const grant = (await exchange.json()) as { access_token?: string; error?: string };
    const userToken = grant.access_token;
    if (grant.error || !userToken) return false;

    let url: string | null = `${this.config.apiUrl}/user/installations?per_page=100`;
    for (let page = 1; url && page <= MAX_PAGES; page++) {
      const res = await this.request(url, { authorization: `Bearer ${userToken}` });
      const data = (await res.json()) as { total_count: number; installations: { id: number }[] };
      if (
        data.installations.some(
          (installation) => String(installation.id) === installationExternalId,
        )
      ) {
        return true;
      }
      url = nextLink(res.headers.get('link'));
    }
    return false;
  }

  private async installationToken(
    installationId: string,
    repositoryId?: string,
  ): Promise<CachedToken> {
    const cacheKey = repositoryId ? `${installationId}:${repositoryId}` : installationId;
    const cached = this.tokens.get(cacheKey);
    if (cached && cached.expiresAt - TOKEN_SAFETY_MS > this.now()) return cached;

    const body = repositoryId
      ? { repository_ids: [Number(repositoryId)], permissions: { contents: 'read' } }
      : undefined;
    const res = await this.request(
      `${this.config.apiUrl}/app/installations/${encodeURIComponent(installationId)}/access_tokens`,
      {
        method: 'POST',
        authorization: `Bearer ${this.appJwt()}`,
        body,
        notFound: 'installation_not_found',
      },
    );
    const data = (await res.json()) as { token: string; expires_at: string };
    const token = { token: data.token, expiresAt: Date.parse(data.expires_at) };
    if (!Number.isFinite(token.expiresAt)) throw new GitProviderError('provider_error');
    for (const [key, entry] of this.tokens) {
      if (entry.expiresAt - TOKEN_SAFETY_MS <= this.now()) this.tokens.delete(key);
    }
    this.tokens.set(cacheKey, token);
    return token;
  }

  private rateLimitWait(res: Response): number | null {
    const retryAfter = res.headers.get('retry-after');
    if (retryAfter) {
      const seconds = Number(retryAfter);
      return Number.isFinite(seconds) ? seconds * 1000 : 0;
    }
    if (res.headers.get('x-ratelimit-remaining') === '0') {
      const reset = Number(res.headers.get('x-ratelimit-reset'));
      return Number.isFinite(reset) && reset > 0 ? Math.max(0, reset * 1000 - this.now()) : 0;
    }
    return null;
  }

  private async request(url: string, options: RequestOptions = {}): Promise<Response> {
    const headers: Record<string, string> = options.oauth
      ? { Accept: 'application/json', 'User-Agent': 'getgitops' }
      : {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': API_VERSION,
          'User-Agent': 'getgitops',
        };
    if (options.authorization) headers.Authorization = options.authorization;
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';

    for (let attempt = 0; ; attempt++) {
      const canRetry = attempt < MAX_RETRIES;
      let res: Response;
      try {
        res = await this.fetchFn(url, {
          method: options.method ?? 'GET',
          headers,
          body: options.body === undefined ? undefined : JSON.stringify(options.body),
        });
      } catch (cause) {
        if (!canRetry) throw new GitProviderError('network_error', { cause });
        await this.sleep(200 * 2 ** attempt);
        continue;
      }

      if (res.ok) return res;
      const detail = await res.text().catch(() => '');

      if (res.status >= 500) {
        if (!canRetry) throw new GitProviderError('provider_error', { cause: detail });
        await this.sleep(200 * 2 ** attempt);
        continue;
      }
      if (res.status === 403 || res.status === 429) {
        const wait = this.rateLimitWait(res);
        if (wait !== null || res.status === 429) {
          const waitMs = wait ?? 0;
          if (waitMs > MAX_RATE_LIMIT_WAIT_MS || !canRetry) {
            throw new GitProviderError('rate_limited', { cause: detail });
          }
          await this.sleep(waitMs);
          continue;
        }
        throw new GitProviderError('forbidden', { cause: detail });
      }
      if (res.status === 401) throw new GitProviderError('unauthorized', { cause: detail });
      if (res.status === 404) {
        throw new GitProviderError(options.notFound ?? 'not_found', { cause: detail });
      }
      throw new GitProviderError('provider_error', { cause: `${res.status} ${detail}` });
    }
  }
}
