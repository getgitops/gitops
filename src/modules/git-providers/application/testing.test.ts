import { describe, expect, it } from 'vitest';
import { FakeGitProvider } from './testing';

const account = {
  externalId: '1',
  login: 'acme',
  type: 'organization',
  repositorySelection: 'all',
} as const;
const repository = {
  externalId: '10',
  fullName: 'acme/api',
  name: 'api',
  owner: 'acme',
  defaultBranch: 'main',
  private: true,
  archived: false,
  htmlUrl: 'https://github.com/acme/api',
};

describe('FakeGitProvider', () => {
  it('serves installations, repositories and code grants, and fails on demand', async () => {
    const fake = new FakeGitProvider()
      .addInstallation(account, [repository])
      .grantCode('ok', ['1']);
    expect(await fake.getInstallation('1')).toEqual(account);
    expect(await fake.listRepositories('1')).toEqual([repository]);
    expect((await fake.cloneCredentials('1', '10')).username).toBe('x-access-token');
    expect(await fake.userCanAccessInstallation('ok', '1')).toBe(true);
    expect(await fake.userCanAccessInstallation('ok', '2')).toBe(false);
    await expect(fake.getInstallation('2')).rejects.toMatchObject({
      code: 'installation_not_found',
    });
    fake.failWith('rate_limited');
    await expect(fake.listRepositories('1')).rejects.toMatchObject({ code: 'rate_limited' });
  });
});
