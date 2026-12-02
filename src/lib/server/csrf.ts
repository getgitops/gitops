/**
 * SvelteKit's CSRF origin check, done here instead of by the framework (`csrf.trustedOrigins:
 * ['*']` in `vite.config.ts`) so a few routes can be exempt: Slack posts its commands and forms
 * as `application/x-www-form-urlencoded` without an `Origin` header, which SvelteKit would refuse
 * in production. Those routes authenticate every request with Slack's HMAC signature instead.
 * The OAuth endpoints for MCP clients (ADR 0006) are exempt for the same reason: they are called
 * by other servers, not by a browser form, use no cookies and authenticate by the protocol itself.
 */

const FORM_CONTENT_TYPES = [
  'application/x-www-form-urlencoded',
  'multipart/form-data',
  'text/plain',
  // what `enhance` sends for forms with files
  'application/x-sveltekit-formdata',
];
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Routes that verify their own requests, and nothing else: Slack's `X-Slack-Signature`, the
 * bearer token Google Chat signs for the Chat app's events, and the
 * OAuth endpoints that read no cookie and are authenticated by PKCE (`/oauth/token`), the refresh
 * token (`/oauth/token`, `/oauth/revoke`) or nothing sensitive at all (`/oauth/register`).
 * `/oauth/authorize` is NOT exempt: its consent form uses the session cookie.
 */
export const CSRF_EXEMPT_PATHS = new Set([
  '/api/slack/commands',
  '/api/slack/interactions',
  '/api/google-chat/events',
  // GitHub's webhooks: HMAC signature (`X-Hub-Signature-256`); GitHub sends no Origin and can be
  // set to `application/x-www-form-urlencoded`, which the form check would refuse
  '/api/integrations/github/webhook',
  '/oauth/register',
  '/oauth/token',
  '/oauth/revoke',
]);

function isFormContentType(header: string | null): boolean {
  const type = header?.split(';', 1)[0].trim().toLowerCase() ?? '';
  return FORM_CONTENT_TYPES.includes(type);
}

/** Same rule as SvelteKit's `is_csrf_forbidden` (no trusted origins), plus the exempt paths. */
export function isCsrfForbidden(request: Request, url: URL): boolean {
  if (CSRF_EXEMPT_PATHS.has(url.pathname)) return false;
  // internal worker API: bearer token, no cookies (bodiless POSTs such as heartbeat have no content type)
  if (url.pathname.startsWith('/api/internal/analysis-jobs/')) return false;
  const contentType = request.headers.get('content-type');
  return (
    (!contentType || isFormContentType(contentType)) &&
    MUTATING_METHODS.has(request.method) &&
    request.headers.get('origin') !== url.origin
  );
}

export function csrfForbiddenResponse(request: Request): Response {
  const message = `Cross-site ${request.method} form submissions are forbidden`;
  if (request.headers.get('accept') === 'application/json') {
    return Response.json({ message }, { status: 403 });
  }
  return new Response(message, { status: 403, headers: { 'content-type': 'text/plain' } });
}
