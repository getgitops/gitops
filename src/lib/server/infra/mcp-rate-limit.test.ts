import { describe, expect, it } from 'vitest';
import { RateLimiter } from './rate-limit';
import { consumeMcpRateLimit, parseMcpRateLimit } from './mcp-rate-limit';

describe('consumeMcpRateLimit', () => {
  it('answers 429 with Retry-After once the key is over its limit', async () => {
    let now = 0;
    const limiter = new RateLimiter({ limit: 2, windowMs: 60_000 }, () => now);
    expect(consumeMcpRateLimit(limiter, 'k1')).toBeNull();
    expect(consumeMcpRateLimit(limiter, 'k1')).toBeNull();

    now = 59_500;
    const res = consumeMcpRateLimit(limiter, 'k1');
    expect(res?.status).toBe(429);
    expect(res?.headers.get('retry-after')).toBe('1');
    expect((await res!.json()).code).toBe('rate_limited');

    now = 1000;
    expect(consumeMcpRateLimit(limiter, 'k1')?.headers.get('retry-after')).toBe('59');
  });

  it('counts each key on its own and recovers after the window', () => {
    let now = 0;
    const limiter = new RateLimiter({ limit: 1, windowMs: 60_000 }, () => now);
    expect(consumeMcpRateLimit(limiter, 'a')).toBeNull();
    expect(consumeMcpRateLimit(limiter, 'b')).toBeNull();
    expect(consumeMcpRateLimit(limiter, 'a')?.status).toBe(429);
    now = 60_000;
    expect(consumeMcpRateLimit(limiter, 'a')).toBeNull();
  });
});

describe('parseMcpRateLimit', () => {
  it('uses the default for missing or invalid values', () => {
    expect(parseMcpRateLimit(undefined)).toBe(120);
    expect(parseMcpRateLimit('abc')).toBe(120);
    expect(parseMcpRateLimit('0')).toBe(120);
    expect(parseMcpRateLimit('30')).toBe(30);
  });
});
