import type { AlertLocals } from '#lib/server/alerts/access';

export { callerCan } from '#lib/server/alerts/access';

/** What a public API handler reads from `event.locals` (same shape the alerts access helpers use). */
export type ApiLocals = AlertLocals;

export type ApiErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'invalid_request'
  | 'invalid_cursor'
  | 'validation_failed'
  | 'mcp_monitor_secrets_not_allowed'
  | 'module_disabled'
  | 'rate_limited';

/** Error response: `{ error, code, errors? }`. */
export function apiError(
  status: number,
  code: ApiErrorCode,
  message: string,
  errors?: Record<string, string>,
  headers?: HeadersInit,
): Response {
  const body: { error: string; code: ApiErrorCode; errors?: Record<string, string> } = {
    error: message,
    code,
  };
  if (errors) body.errors = errors;
  return Response.json(body, { status, headers });
}

export const notFound = (message = 'Not found') => apiError(404, 'not_found', message);

export const forbidden = (message = 'Forbidden') => apiError(403, 'forbidden', message);

export const badRequest = (
  message: string,
  code: 'invalid_request' | 'invalid_cursor' = 'invalid_request',
) => apiError(400, code, message);

export function ok<T>(data: T, status = 200): Response {
  return Response.json(data, { status });
}

/** Paginated list response. */
export function list<T>(items: T[], nextCursor: string | null): Response {
  return Response.json({ items, nextCursor });
}

export function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ o: offset })).toString('base64url');
}

function decodeCursor(cursor: string): number | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    const o = (parsed as { o?: unknown } | null)?.o;
    return typeof o === 'number' && Number.isInteger(o) && o >= 0 ? o : null;
  } catch {
    return null;
  }
}

export type Pagination =
  { ok: true; limit: number; offset: number } | { ok: false; response: Response };

/** Reads `limit` (clamped to `maxLimit`) and the opaque `cursor` from the query string. */
export function parsePagination(
  url: URL,
  { defaultLimit = 25, maxLimit = 100 }: { defaultLimit?: number; maxLimit?: number } = {},
): Pagination {
  let limit = defaultLimit;
  const rawLimit = url.searchParams.get('limit');
  if (rawLimit !== null) {
    const n = Number(rawLimit);
    if (rawLimit.trim() === '' || !Number.isInteger(n) || n < 1) {
      return { ok: false, response: badRequest('limit must be a positive integer') };
    }
    limit = Math.min(n, maxLimit);
  }

  let offset = 0;
  const cursor = url.searchParams.get('cursor');
  if (cursor) {
    const decoded = decodeCursor(cursor);
    if (decoded === null) {
      return { ok: false, response: badRequest('Invalid cursor', 'invalid_cursor') };
    }
    offset = decoded;
  }
  return { ok: true, limit, offset };
}

/** Slices one page out of `all` and returns the cursor for the next one (null on the last page). */
export function paginate<T>(
  all: T[],
  { limit, offset }: { limit: number; offset: number },
): { items: T[]; nextCursor: string | null } {
  const items = all.slice(offset, offset + limit);
  const next = offset + limit;
  return { items, nextCursor: next < all.length ? encodeCursor(next) : null };
}

/** True when the request was authenticated with an MCP-audience API key. */
export function isMcpCaller(locals: { apiKey?: { audience?: 'api' | 'mcp' } | null }): boolean {
  return locals.apiKey?.audience === 'mcp';
}
