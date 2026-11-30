import { describe, expect, it, vi } from 'vitest';

const set = vi.hoisted(() => vi.fn());

vi.mock('#lib/server/gitdb', () => ({
  getGitDb: () => ({
    update: () => ({ set: (values: unknown) => (set(values), { where: async () => {} }) }),
  }),
}));

import { ApiKeyRepository } from './apikey.repository';

const material = { keyPrefix: 'gvs_abc', keyHash: 'h', expiresAt: null };

describe('ApiKeyRepository.updateKeyMaterial', () => {
  it('does not touch revokedAt when rotating an OAuth key, so a revocation survives', async () => {
    set.mockClear();
    await new ApiKeyRepository().updateKeyMaterial('k', {
      ...material,
      refreshHash: 'r',
      refreshExpiresAt: '2026-12-30T00:00:00.000Z',
    });
    expect(set.mock.calls[0][0]).not.toHaveProperty('revokedAt');
    expect(set.mock.calls[0][0]).toMatchObject({ refreshHash: 'r' });
  });

  it('still clears revokedAt on a manual regenerate', async () => {
    set.mockClear();
    await new ApiKeyRepository().updateKeyMaterial('k', material);
    expect(set.mock.calls[0][0]).toMatchObject({ revokedAt: null });
  });
});
