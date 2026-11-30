import crypto from 'crypto';

/** A public OAuth client registered dynamically (RFC 7591). */
export type OAuthClient = {
  id: string;
  clientId: string;
  clientName: string;
  redirectUris: string[];
  createdAt: string;
  lastUsedAt: string | null;
};

export const OAUTH_SCOPE = 'mcp';
export const MAX_REDIRECT_URIS = 5;
export const MAX_CLIENT_NAME_LENGTH = 100;
export const DEFAULT_CLIENT_NAME = 'MCP client';

export type RegistrationErrorCode = 'invalid_redirect_uri' | 'invalid_client_metadata';

export class OAuthRegistrationError extends Error {
  constructor(
    readonly code: RegistrationErrorCode,
    description: string,
  ) {
    super(description);
  }
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** `https:` anywhere, `http:` only on loopback, never with a fragment. */
export function isValidRedirectUri(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2000) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.hash || value.includes('#')) return false;
  if (url.username || url.password) return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname);
}

export type ValidatedRegistration = { clientName: string; redirectUris: string[] };

/** Validates an RFC 7591 registration body for a public client. Throws `OAuthRegistrationError`. */
export function validateRegistration(body: unknown): ValidatedRegistration {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new OAuthRegistrationError('invalid_client_metadata', 'The body must be a JSON object');
  }
  const input = body as Record<string, unknown>;

  const uris = input.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0) {
    throw new OAuthRegistrationError('invalid_redirect_uri', 'redirect_uris is required');
  }
  if (uris.length > MAX_REDIRECT_URIS) {
    throw new OAuthRegistrationError(
      'invalid_redirect_uri',
      `At most ${MAX_REDIRECT_URIS} redirect_uris are allowed`,
    );
  }
  for (const uri of uris) {
    if (!isValidRedirectUri(uri)) {
      throw new OAuthRegistrationError(
        'invalid_redirect_uri',
        'Each redirect URI must be https (http only for localhost) and have no fragment',
      );
    }
  }

  const method = input.token_endpoint_auth_method;
  if (method !== undefined && method !== 'none') {
    throw new OAuthRegistrationError(
      'invalid_client_metadata',
      'Only token_endpoint_auth_method "none" is supported',
    );
  }

  let clientName = DEFAULT_CLIENT_NAME;
  if (input.client_name !== undefined && input.client_name !== null) {
    if (typeof input.client_name !== 'string') {
      throw new OAuthRegistrationError('invalid_client_metadata', 'client_name must be a string');
    }
    // control characters would break the consent screen and the logs
    const trimmed = [...input.client_name]
      .filter((char) => char.charCodeAt(0) > 31 && char.charCodeAt(0) !== 127)
      .join('')
      .trim();
    if (trimmed.length > MAX_CLIENT_NAME_LENGTH) {
      throw new OAuthRegistrationError(
        'invalid_client_metadata',
        `client_name is at most ${MAX_CLIENT_NAME_LENGTH} characters`,
      );
    }
    if (trimmed) clientName = trimmed;
  }

  return { clientName, redirectUris: [...new Set(uris as string[])] };
}

/** PKCE S256: base64url(sha256(verifier)) equals the challenge, in constant time. */
export function verifyPkceS256(codeVerifier: string, codeChallenge: string): boolean {
  // RFC 7636: the verifier is 43-128 characters of [A-Za-z0-9-._~]
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(codeVerifier)) return false;
  const expected = Buffer.from(
    crypto.createHash('sha256').update(codeVerifier).digest('base64url'),
  );
  const received = Buffer.from(codeChallenge);
  return expected.length === received.length && crypto.timingSafeEqual(expected, received);
}

/** Resource URIs compare without a trailing slash. */
export function normalizeResource(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

/** Parses `MCP_OAUTH_RESOURCES`: comma-separated absolute URLs; anything else is dropped. */
export function parseOAuthResources(value: string | undefined | null): string[] {
  const resources: string[] = [];
  for (const part of (value ?? '').split(',')) {
    const candidate = normalizeResource(part);
    if (!candidate) continue;
    try {
      const url = new URL(candidate);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') continue;
    } catch {
      continue;
    }
    if (!resources.includes(candidate)) resources.push(candidate);
  }
  return resources;
}

export function generateClientId(): string {
  return `goc_${crypto.randomBytes(16).toString('hex')}`;
}
