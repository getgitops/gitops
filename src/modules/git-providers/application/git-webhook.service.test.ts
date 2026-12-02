import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitConnectionRow } from '../domain/git-connection.domain';
import type { GitProviderEvent, PushEvent } from '../domain/git-events';
import { InMemoryGitConnectionRepository } from '../infrastructure/repositories/in-memory.repositories';
import { GitWebhookService } from './git-webhook.service';

const row: GitConnectionRow = {
  id: 'conn-1',
  organizationId: 'org-1',
  provider: 'github',
  name: 'acme',
  externalId: '1001',
  accountLogin: 'acme',
  accountType: 'organization',
  repositorySelection: 'selected',
  status: 'active',
  createdBy: 'user-1',
  lastSyncedAt: null,
  lastError: 'provider_error',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const push: PushEvent = {
  type: 'push',
  installationExternalId: '1001',
  repository: { externalId: '2002', fullName: 'acme/web', defaultBranch: 'main' },
  ref: 'refs/heads/main',
  branch: 'main',
  sha: '2'.repeat(40),
  before: '1'.repeat(40),
  pusher: 'octo-user',
  headCommit: null,
};

function createFixture(status: GitConnectionRow['status'] = 'active') {
  const repository = new InMemoryGitConnectionRepository();
  repository.rows.push({ ...row, status });
  const handlers = {
    repositoriesChanged: vi.fn(),
    repositoryChanged: vi.fn(),
    push: vi.fn(),
    connectionRemoved: vi.fn(),
  };
  const service = new GitWebhookService(repository, handlers);
  return { repository, handlers, service, current: () => repository.rows[0] };
}

describe('GitWebhookService', () => {
  let fixture: ReturnType<typeof createFixture>;
  beforeEach(() => {
    fixture = createFixture();
  });

  it('ignores events of unknown installations', async () => {
    await fixture.service.handle('github', { ...push, installationExternalId: '9999' });
    expect(fixture.handlers.push).not.toHaveBeenCalled();
  });

  it('delegates push, repository and repositories events with the connection', async () => {
    await fixture.service.handle('github', push);
    expect(fixture.handlers.push).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'conn-1' }),
      push,
    );
    const changed: GitProviderEvent = {
      type: 'repositories_changed',
      installationExternalId: '1001',
      added: [],
      removed: [],
    };
    await fixture.service.handle('github', changed);
    expect(fixture.handlers.repositoriesChanged).toHaveBeenCalledOnce();
    const repo = {
      type: 'repository',
      installationExternalId: '1001',
      action: 'archived',
      repository: {
        externalId: '2002',
        fullName: 'acme/web',
        defaultBranch: 'main',
        archived: true,
        private: false,
      },
    } as const;
    await fixture.service.handle('github', repo);
    expect(fixture.handlers.repositoryChanged).toHaveBeenCalledOnce();
  });

  it('suspends, reactivates and removes the connection', async () => {
    const event = (action: 'suspended' | 'unsuspended' | 'deleted') =>
      ({ type: 'installation', installationExternalId: '1001', action }) as const;
    await fixture.service.handle('github', event('suspended'));
    expect(fixture.current().status).toBe('suspended');
    await fixture.service.handle('github', event('unsuspended'));
    expect(fixture.current().status).toBe('active');
    await fixture.service.handle('github', event('deleted'));
    expect(fixture.current().status).toBe('removed');
    expect(fixture.handlers.connectionRemoved).toHaveBeenCalledOnce();
  });

  it('never reactivates a removed connection and does not repeat the removal', async () => {
    const removed = createFixture('removed');
    await removed.service.handle('github', {
      type: 'installation',
      installationExternalId: '1001',
      action: 'unsuspended',
    });
    await removed.service.handle('github', {
      type: 'installation',
      installationExternalId: '1001',
      action: 'deleted',
    });
    expect(removed.current().status).toBe('removed');
    expect(removed.handlers.connectionRemoved).not.toHaveBeenCalled();
  });

  it('clears the last error when permissions are accepted', async () => {
    await fixture.service.handle('github', {
      type: 'installation',
      installationExternalId: '1001',
      action: 'permissions_accepted',
    });
    expect(fixture.current().lastError).toBeNull();
  });

  it('does not create connections on installation created', async () => {
    await fixture.service.handle('github', {
      type: 'installation',
      installationExternalId: '4242',
      action: 'created',
    });
    expect(fixture.repository.rows).toHaveLength(1);
  });

  it('ignores non-installation events of removed connections', async () => {
    const removed = createFixture('removed');
    await removed.service.handle('github', push);
    expect(removed.handlers.push).not.toHaveBeenCalled();
  });
});
