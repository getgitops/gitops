import { apiError } from '#lib/server/api';
import { RateLimiter } from './rate-limit';

export const DEFAULT_MCP_RATE_LIMIT_PER_MINUTE = 120;

/** Parses `MCP_RATE_LIMIT_PER_MINUTE`; anything that is not a positive integer falls back to the default. */
export function parseMcpRateLimit(value: string | undefined | null): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_MCP_RATE_LIMIT_PER_MINUTE;
}

/**
 * Counts one request of an `mcp` key (key = api key id). Returns the 429 response when the key is
 * over its limit, `null` otherwise. Per process, like every other limiter.
 */
export function consumeMcpRateLimit(limiter: RateLimiter, apiKeyId: string): Response | null {
  const decision = limiter.consume(apiKeyId);
  if (decision.allowed) return null;
  const retryAfter = Math.max(1, Math.ceil(decision.retryAfterMs / 1000));
  return apiError(
    429,
    'rate_limited',
    'Too many requests for this MCP key. Try again later.',
    undefined,
    { 'retry-after': String(retryAfter) },
  );
}

export function createMcpRateLimiter(limitPerMinute: number): RateLimiter {
  return new RateLimiter({ limit: limitPerMinute, windowMs: 60_000 });
}
