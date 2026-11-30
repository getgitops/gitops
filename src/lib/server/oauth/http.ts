import * as env from '$app/env/private';
import { oauthService } from '#modules/auth';

/**
 * Shared bits of the public OAuth endpoints (ADR 0006): they are CORS-open (no credentials, no
 * cookies: the protocol authenticates them), `no-store`, and 404 when OAuth is not configured.
 */
export const OAUTH_PUBLIC_PATHS = [
  '/.well-known/oauth-authorization-server',
  '/oauth/register',
  '/oauth/token',
  '/oauth/revoke',
] as const;

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'Content-Type, Authorization',
  'access-control-max-age': '86400',
};

export function isOAuthPublicPath(pathname: string): boolean {
  return (OAUTH_PUBLIC_PATHS as readonly string[]).includes(pathname);
}

/** Public origin of GitOps without a trailing slash: `ORIGIN` when set, the request's otherwise. */
export function oauthIssuer(url: URL): string {
  return (env.ORIGIN?.trim() || url.origin).replace(/\/+$/, '');
}

export function oauthJson(body: unknown, status = 200, headers: HeadersInit = {}): Response {
  return Response.json(body, {
    status,
    headers: { 'cache-control': 'no-store', pragma: 'no-cache', ...CORS_HEADERS, ...headers },
  });
}

export function oauthError(status: number, error: string, description: string): Response {
  return oauthJson({ error, error_description: description }, status);
}

export function oauthDisabled(): Response {
  return new Response('Not found', { status: 404 });
}

export function oauthPreflight(): Response {
  if (!oauthService.isEnabled()) return oauthDisabled();
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

/** Form-encoded (the standard) or JSON body as a flat string map; `null` when it is neither. */
export async function readOAuthBody(request: Request): Promise<Record<string, string> | null> {
  const type = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  try {
    if (type === 'application/json') {
      const body: unknown = await request.json();
      if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
      return Object.fromEntries(
        Object.entries(body).filter(([, value]) => typeof value === 'string'),
      ) as Record<string, string>;
    }
    if (type === 'application/x-www-form-urlencoded') {
      return Object.fromEntries(new URLSearchParams(await request.text()));
    }
  } catch {
    return null;
  }
  return null;
}
