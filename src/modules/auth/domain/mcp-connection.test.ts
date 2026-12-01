import { describe, expect, it } from 'vitest';
import { hasActiveMcpConnection, isActiveMcpConnection } from './mcp-connection';

const now = new Date('2026-11-30T12:00:00.000Z');
const past = '2026-11-01T00:00:00.000Z';
const future = '2026-12-31T00:00:00.000Z';

const manual = {
  audience: 'mcp' as const,
  revokedAt: null,
  expiresAt: null,
  oauthClientId: null,
  refreshExpiresAt: null,
};

describe('isActiveMcpConnection', () => {
  it('counts a manual key without expiry or with a future expiry', () => {
    expect(isActiveMcpConnection(manual, now)).toBe(true);
    expect(isActiveMcpConnection({ ...manual, expiresAt: future }, now)).toBe(true);
  });

  it('ignores expired, revoked and non-mcp manual keys', () => {
    expect(isActiveMcpConnection({ ...manual, expiresAt: past }, now)).toBe(false);
    expect(isActiveMcpConnection({ ...manual, revokedAt: past }, now)).toBe(false);
    expect(isActiveMcpConnection({ ...manual, audience: 'api' }, now)).toBe(false);
  });

  it('judges an OAuth key by its refresh window, not by the hour-long access token', () => {
    const oauth = { ...manual, oauthClientId: 'client-1', expiresAt: past };
    expect(isActiveMcpConnection({ ...oauth, refreshExpiresAt: future }, now)).toBe(true);
    expect(isActiveMcpConnection({ ...oauth, refreshExpiresAt: past }, now)).toBe(false);
    expect(isActiveMcpConnection({ ...oauth, refreshExpiresAt: null }, now)).toBe(false);
    expect(
      isActiveMcpConnection({ ...oauth, refreshExpiresAt: future, revokedAt: past }, now),
    ).toBe(false);
  });
});

describe('hasActiveMcpConnection', () => {
  it('is true when any key is active', () => {
    expect(hasActiveMcpConnection([{ ...manual, revokedAt: past }, manual], now)).toBe(true);
  });

  it('is false with no keys or none active', () => {
    expect(hasActiveMcpConnection([], now)).toBe(false);
    expect(hasActiveMcpConnection([{ ...manual, expiresAt: past }], now)).toBe(false);
  });
});
