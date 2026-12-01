import type { ApiKeyView } from './entities';

type McpConnectionKey = Pick<
  ApiKeyView,
  'audience' | 'revokedAt' | 'expiresAt' | 'oauthClientId' | 'refreshExpiresAt'
>;

function isFuture(value: string | null | undefined, now: Date): boolean {
  if (!value) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && time > now.getTime();
}

/**
 * An MCP connection is active when the key has `audience: 'mcp'`, is not revoked and has not
 * expired. An OAuth key lives one hour but renews itself, so what counts is its refresh window
 * (`refreshExpiresAt`); a manual key counts while it has no expiry or the expiry is in the future.
 */
export function isActiveMcpConnection(key: McpConnectionKey, now: Date = new Date()): boolean {
  if (key.audience !== 'mcp' || key.revokedAt) return false;
  if (key.oauthClientId) return isFuture(key.refreshExpiresAt, now);
  return !key.expiresAt || isFuture(key.expiresAt, now);
}

export function hasActiveMcpConnection(
  keys: readonly McpConnectionKey[],
  now: Date = new Date(),
): boolean {
  return keys.some((key) => isActiveMcpConnection(key, now));
}
