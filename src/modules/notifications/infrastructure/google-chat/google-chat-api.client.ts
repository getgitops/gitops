import { createSign } from 'node:crypto';
import { postJson, WebhookDeliveryError } from '#lib/server/infra/http/webhook-request';
import { GOOGLE_CHAT_API_ORIGIN } from '#lib/server/infra/notifications/google-chat/google-chat.transport';
import type { GoogleChatPayload } from '#lib/server/infra/notifications/google-chat/google-chat-cards';
import type { GoogleChatAppConfig } from '../config/google-chat-app.config';

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Posting as the app, listing its spaces and reading memberships: all with app authentication. */
const SCOPE = 'https://www.googleapis.com/auth/chat.bot';
const TOKEN_TTL_SECONDS = 3600;
const TOKEN_MARGIN_MS = 60_000;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_SPACE_PAGES = 10;

export type GoogleChatSpace = { name: string; displayName: string; spaceType: string };

export class GoogleChatApiError extends Error {
  constructor(
    readonly status: number | null,
    message: string,
  ) {
    super(message);
    this.name = 'GoogleChatApiError';
  }
}

const b64url = (value: string | Buffer) => Buffer.from(value).toString('base64url');

/**
 * Google Chat API as the GitOps Chat app (service account, `chat.bot`). The access token is
 * minted from the key (JWT bearer grant) and cached until shortly before it expires; the key never
 * leaves this process and nothing of it is logged.
 */
export class GoogleChatApiClient {
  private token: { value: string; expiresAt: number; key: string } | null = null;

  constructor(
    private readonly readConfig: () => GoogleChatAppConfig | null,
    private readonly fetchFn: FetchLike = (input, init) => fetch(input, init),
    private readonly now: () => number = () => Date.now(),
  ) {}

  private config(): GoogleChatAppConfig {
    const config = this.readConfig();
    if (!config) throw new GoogleChatApiError(null, 'Google Chat app is not configured');
    return config;
  }

  async accessToken(): Promise<string> {
    const config = this.config();
    const key = config.clientEmail;
    if (
      this.token &&
      this.token.key === key &&
      this.token.expiresAt - TOKEN_MARGIN_MS > this.now()
    ) {
      return this.token.value;
    }
    const issuedAt = Math.floor(this.now() / 1000);
    const unsigned = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(
      JSON.stringify({
        iss: config.clientEmail,
        scope: SCOPE,
        aud: config.tokenUri,
        iat: issuedAt,
        exp: issuedAt + TOKEN_TTL_SECONDS,
      }),
    )}`;
    let assertion: string;
    try {
      const signature = createSign('RSA-SHA256').update(unsigned).sign(config.privateKey);
      assertion = `${unsigned}.${b64url(signature)}`;
    } catch {
      throw new GoogleChatApiError(null, 'Google Chat app key cannot sign');
    }
    const response = await this.request(config.tokenUri, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }),
    });
    const body = (await response.json().catch(() => ({}))) as {
      access_token?: string;
      expires_in?: number;
    };
    if (!response.ok || !body.access_token) {
      throw new GoogleChatApiError(
        response.status,
        `Google token request failed: ${response.status}`,
      );
    }
    this.token = {
      value: body.access_token,
      expiresAt: this.now() + (body.expires_in ?? TOKEN_TTL_SECONDS) * 1000,
      key,
    };
    return body.access_token;
  }

  /** Spaces (not direct messages) the app is a member of. */
  async listSpaces(): Promise<GoogleChatSpace[]> {
    const spaces: GoogleChatSpace[] = [];
    let pageToken: string | null = null;
    for (let page = 0; page < MAX_SPACE_PAGES; page += 1) {
      const url = new URL('/v1/spaces', GOOGLE_CHAT_API_ORIGIN);
      url.searchParams.set('pageSize', '1000');
      url.searchParams.set('filter', 'spaceType = "SPACE"');
      if (pageToken) url.searchParams.set('pageToken', pageToken);
      const body = (await this.getJson(url.toString())) as {
        spaces?: Array<{ name?: string; displayName?: string; spaceType?: string }>;
        nextPageToken?: string;
      } | null;
      for (const space of body?.spaces ?? []) {
        if (typeof space.name !== 'string' || space.spaceType !== 'SPACE') continue;
        spaces.push({
          name: space.name,
          displayName: space.displayName || space.name,
          spaceType: space.spaceType,
        });
      }
      pageToken = body?.nextPageToken || null;
      if (!pageToken) break;
    }
    return spaces;
  }

  /**
   * Whether the Google user `userId` (the numeric id of `users/{id}`) is a member of `space`.
   * Not a member, or not visible to the app, is `false`.
   */
  async isMember(space: string, userId: string): Promise<boolean> {
    const url = new URL(
      `/v1/${space}/members/${encodeURIComponent(userId)}`,
      GOOGLE_CHAT_API_ORIGIN,
    );
    const body = (await this.getJson(url.toString(), [403, 404])) as {
      state?: string;
      member?: { name?: string; type?: string };
    } | null;
    if (!body) return false;
    return body.state === 'JOINED' && body.member?.name === `users/${userId}`;
  }

  /** Posts as the app; errors are `WebhookDeliveryError`s, so the channel queue retries them. */
  async createMessage(
    space: string,
    payload: GoogleChatPayload,
    params: Record<string, string>,
  ): Promise<void> {
    let token: string;
    try {
      token = await this.accessToken();
    } catch (error) {
      const status = error instanceof GoogleChatApiError ? error.status : null;
      // a refused key is permanent; the token endpoint being down is not
      throw new WebhookDeliveryError(
        status,
        status === null || status >= 500,
        null,
        status === null ? 'network' : undefined,
      );
    }
    const url = new URL(`/v1/${space}/messages`, GOOGLE_CHAT_API_ORIGIN);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    await postJson(url.toString(), payload, {
      fetch: (input, init) => this.fetchFn(input, init),
      headers: { authorization: `Bearer ${token}` },
    });
  }

  private async getJson(url: string, absent: number[] = []): Promise<unknown> {
    const token = await this.accessToken();
    const response = await this.request(url, { headers: { authorization: `Bearer ${token}` } });
    if (absent.includes(response.status)) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new GoogleChatApiError(response.status, `Google Chat API answered ${response.status}`);
    }
    return response.json();
  }

  private async request(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      return await this.fetchFn(url, { ...init, redirect: 'manual', signal: controller.signal });
    } catch {
      throw new GoogleChatApiError(null, 'Google Chat API unreachable');
    } finally {
      clearTimeout(timer);
    }
  }
}
