import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RecordingEventBus } from '#lib/server/events/testing';
import type { GitConnectionRow } from '../domain/git-connection.domain';
import type { RepositoryChangedEvent } from '../domain/git-events';
import {
  GitProviderError,
  type GitProvider,
  type ProviderRepository,
} from '../domain/git-provider';
import { GitRepositoryError } from '../domain/git-repository.domain';
import {
  InMemoryGitConnectionRepository,
  InMemoryGitRepositoryRepository,
} from '../infrastructure/repositories/in-memory.repositories';
import { GitRepositoryService } from './git-repository.service';
import type { ServiceRef } from './ports';
import { FakeGitProvider } from './testing';

const acme = {
  externalId: '1001',
  login: 'acme',
  type: 'organization',
  repositorySelection: 'all',
} as const;
const labs = { ...acme, externalId: '1002', login: 'acme-labs' } as const;

export const remote = (id: string, name: string, extra: Partial<ProviderRepository> = {}) =>
  ({
    externalId: id,
    fullName: `acme/${name}`,
    name,
    owner: 'acme',
    defaultBranch: 'main',
    private: true,
    archived: false,
    htmlUrl: `https://github.test/acme/${name}`,
    ...extra,
  }) satisfies ProviderRepository;

const connectionRow = (id: string, externalId: string, extra: Partial<GitConnectionRow> = {}) =>
  ({
    id,
    organizationId: 'org-1',
    provider: 'github',
    name: id,
    externalId,
    accountLogin: id,
    accountType: 'organization',
    repositorySelection: 'all',
    status: 'active',
    createdBy: 'user-1',
    lastSyncedAt: null,
    lastError: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...extra,
  }) satisfies GitConnectionRow;

function createFixture() {
  const connections = new InMemoryGitConnectionRepository();
  connections.rows.push(connectionRow('conn-1', '1001'), connectionRow('conn-2', '1002'));
  const repositories = new InMemoryGitRepositoryRepository();
  const provider = new FakeGitProvider()
    .addInstallation(acme, [remote('r1', 'api'), remote('r2', 'web')])
    .addInstallation(labs, [remote('r9', 'lab')]);
  const liveServices = new Map<string, ServiceRef>();
  let ids = 0;
  const events = new RecordingEventBus();
  const service = new GitRepositoryService(
    connections,
    repositories,
    { provider: () => provider as GitProvider, installUrl: () => null },
    { find: async (id) => liveServices.get(id) ?? null },
    {
      find: async (id) =>
        id === 'project-1' ? { id, name: 'Shop', slug: 'shop', organizationId: 'org-1' } : null,
    },
    {
      now: () => Date.parse('2026-03-01T10:00:00.000Z'),
      generateId: () => `repo-${++ids}`,
      events,
    },
  );
  const byExternal = (externalId: string, connectionId = 'conn-1') =>
    repositories.rows.find(
      (row) => row.externalId === externalId && row.connectionId === connectionId,
    );
  return { connections, repositories, provider, service, liveServices, byExternal, events };
}

type Fixture = ReturnType<typeof createFixture>;

describe('GitRepositoryService.syncConnection', () => {
  let fx: Fixture;
  beforeEach(() => {
    fx = createFixture();
  });

  it('adds new repositories as available and stamps the connection', async () => {
    const summary = await fx.service.syncConnection('conn-1');

    expect(summary).toEqual({ added: 2, updated: 0, disconnected: 0, total: 2 });
    expect(fx.repositories.rows.map((row) => [row.fullName, row.status])).toEqual([
      ['acme/api', 'available'],
      ['acme/web', 'available'],
    ]);
    expect(fx.connections.rows[0].lastSyncedAt).toBe('2026-03-01T10:00:00.000Z');
    expect(fx.connections.rows[0].lastError).toBeNull();
  });

  it('writes all the new repositories of a sync in ONE write', async () => {
    fx.repositories.writes = 0;
    await fx.service.syncConnection('conn-1');
    expect(fx.repositories.rows).toHaveLength(2);
    expect(fx.repositories.writes).toBe(1);
  });

  it('updates the changed fields and writes only the rows that change', async () => {
    await fx.service.syncConnection('conn-1');
    fx.repositories.writes = 0;

    fx.provider.setRepositories('1001', [
      remote('r1', 'api-v2', { fullName: 'acme/api-v2', defaultBranch: 'develop', private: false }),
      remote('r2', 'web'),
    ]);
    const summary = await fx.service.syncConnection('conn-1');

    expect(summary).toEqual({ added: 0, updated: 1, disconnected: 0, total: 2 });
    expect(fx.repositories.writes).toBe(1);
    expect(fx.byExternal('r1')).toMatchObject({
      name: 'api-v2',
      fullName: 'acme/api-v2',
      defaultBranch: 'develop',
      private: false,
    });
  });

  it('writes nothing when nothing changed', async () => {
    await fx.service.syncConnection('conn-1');
    fx.repositories.writes = 0;
    await fx.service.syncConnection('conn-1');
    expect(fx.repositories.writes).toBe(0);
  });

  it('disconnects repositories that disappear, keeping project and service', async () => {
    await fx.service.syncConnection('conn-1');
    await fx.repositories.update(fx.byExternal('r2')!.id, {
      status: 'assigned',
      projectId: 'project-1',
      serviceId: 'svc-1',
    });
    fx.provider.setRepositories('1001', [remote('r1', 'api')]);

    const summary = await fx.service.syncConnection('conn-1');

    expect(summary).toMatchObject({ disconnected: 1, total: 1 });
    expect(fx.byExternal('r2')).toMatchObject({
      status: 'disconnected',
      projectId: 'project-1',
      serviceId: 'svc-1',
    });
  });

  it('publishes repository.disconnected only for assigned repositories that disappear', async () => {
    await fx.service.syncConnection('conn-1');
    await fx.repositories.update(fx.byExternal('r2')!.id, {
      status: 'assigned',
      projectId: 'project-1',
      serviceId: 'svc-1',
    });
    fx.provider.setRepositories('1001', []);

    await fx.service.syncConnection('conn-1');

    // r1 was `available`: nobody owns it, so no event; r2 belongs to a project
    expect(fx.events.types()).toEqual(['git_provider.repository.disconnected']);
    const [event] = fx.events.ofType('git_provider.repository.disconnected');
    expect(event.scope).toEqual({ organizationId: 'org-1', projectId: 'project-1' });
    expect(event.payload).toEqual({
      repositoryId: fx.byExternal('r2')!.id,
      connectionId: 'conn-1',
      provider: 'github',
      fullName: 'acme/web',
      name: 'web',
      projectId: 'project-1',
      serviceId: 'svc-1',
      reason: 'unavailable',
    });

    // a second sync finds them already disconnected: no repeats
    await fx.service.syncConnection('conn-1');
    expect(fx.events.events).toHaveLength(1);
  });

  it('reappearing repositories are assigned again if their service exists, available if not', async () => {
    await fx.service.syncConnection('conn-1');
    await fx.repositories.update(fx.byExternal('r1')!.id, {
      status: 'disconnected',
      projectId: 'project-1',
      serviceId: 'svc-1',
    });
    await fx.repositories.update(fx.byExternal('r2')!.id, {
      status: 'disconnected',
      projectId: 'project-1',
      serviceId: 'svc-gone',
    });
    fx.liveServices.set('svc-1', {
      id: 'svc-1',
      projectId: 'project-1',
      slug: 'api',
      name: 'api',
      source: null,
    });

    await fx.service.syncConnection('conn-1');

    expect(fx.byExternal('r1')).toMatchObject({ status: 'assigned', serviceId: 'svc-1' });
    expect(fx.byExternal('r2')).toMatchObject({
      status: 'available',
      projectId: null,
      serviceId: null,
    });
  });

  it('refuses removed connections without touching them', async () => {
    fx.connections.rows[0].status = 'removed';
    await expect(fx.service.syncConnection('conn-1')).rejects.toMatchObject({
      code: 'connection_removed',
    });
    expect(fx.provider.calls).toEqual([]);
  });

  it('refuses suspended connections and records why', async () => {
    fx.connections.rows[0].status = 'suspended';
    await expect(fx.service.syncConnection('conn-1')).rejects.toBeInstanceOf(GitRepositoryError);
    expect(fx.connections.rows[0].lastError).toBe('connection_suspended');
    expect(fx.provider.calls).toEqual([]);
  });

  it('publishes connection.sync_failed with the short code, once per code', async () => {
    fx.provider.failWith('rate_limited');
    await expect(fx.service.syncConnection('conn-1')).rejects.toBeInstanceOf(GitProviderError);
    await expect(fx.service.syncConnection('conn-1')).rejects.toBeInstanceOf(GitProviderError);

    expect(fx.events.types()).toEqual(['git_provider.connection.sync_failed']);
    const [event] = fx.events.ofType('git_provider.connection.sync_failed');
    expect(event.scope).toEqual({ organizationId: 'org-1' });
    expect(event.payload).toEqual({
      connectionId: 'conn-1',
      name: 'conn-1',
      provider: 'github',
      accountLogin: 'conn-1',
      error: 'rate_limited',
    });

    // another code is news again; a success publishes nothing
    fx.provider.failWith('installation_not_found');
    await expect(fx.service.syncConnection('conn-1')).rejects.toBeInstanceOf(GitProviderError);
    expect(fx.events.events).toHaveLength(2);
    fx.provider.failWith(null);
    await fx.service.syncConnection('conn-1');
    expect(fx.events.events).toHaveLength(2);
  });

  it('publishes connection.sync_failed when the connection is suspended', async () => {
    fx.connections.rows[0].status = 'suspended';
    await expect(fx.service.syncConnection('conn-1')).rejects.toBeInstanceOf(GitRepositoryError);
    expect(fx.events.ofType('git_provider.connection.sync_failed')[0].payload.error).toBe(
      'connection_suspended',
    );
  });

  it('stores the short code and rethrows when the provider fails', async () => {
    fx.provider.failWith('rate_limited');
    await expect(fx.service.syncConnection('conn-1')).rejects.toBeInstanceOf(GitProviderError);
    expect(fx.connections.rows[0].lastError).toBe('rate_limited');
    expect(fx.connections.rows[0].lastSyncedAt).toBeNull();

    fx.provider.failWith(null);
    await fx.service.syncConnection('conn-1');
    expect(fx.connections.rows[0].lastError).toBeNull();
  });

  it('keeps two connections independent, even with the same external id', async () => {
    fx.provider.setRepositories('1002', [remote('r1', 'other')]);
    await fx.service.syncConnection('conn-1');
    await fx.service.syncConnection('conn-2');

    expect(fx.repositories.rows).toHaveLength(3);
    expect(fx.byExternal('r1', 'conn-1')?.name).toBe('api');
    expect(fx.byExternal('r1', 'conn-2')?.name).toBe('other');

    fx.provider.setRepositories('1002', []);
    await fx.service.syncConnection('conn-2');
    expect(fx.byExternal('r1', 'conn-2')?.status).toBe('disconnected');
    expect(fx.byExternal('r1', 'conn-1')?.status).toBe('available');
  });

  it('shares one run between concurrent syncs of the same connection', async () => {
    const [a, b] = await Promise.all([
      fx.service.syncConnection('conn-1'),
      fx.service.syncConnection('conn-1'),
    ]);
    expect(a).toBe(b);
    expect(fx.provider.calls.filter((call) => call.startsWith('listRepositories'))).toHaveLength(1);
    expect(fx.repositories.rows).toHaveLength(2);

    await fx.service.syncConnection('conn-1');
    expect(fx.provider.calls.filter((call) => call.startsWith('listRepositories'))).toHaveLength(2);
  });
});

describe('GitRepositoryService.syncOrganization', () => {
  it('syncs active connections in series and keeps going after a failure', async () => {
    const fx = createFixture();
    fx.connections.rows.push(connectionRow('conn-3', '1003'));
    fx.connections.rows.push(connectionRow('conn-4', '1004', { status: 'removed' }));

    const results = await fx.service.syncOrganization('org-1');

    expect(results).toEqual([
      { connectionId: 'conn-1', error: null, summary: expect.objectContaining({ added: 2 }) },
      { connectionId: 'conn-2', error: null, summary: expect.objectContaining({ added: 1 }) },
      { connectionId: 'conn-3', error: 'installation_not_found', summary: null },
    ]);
    expect(fx.connections.rows[2].lastError).toBe('installation_not_found');
  });
});

describe('GitRepositoryService catalog', () => {
  it('lists with connection name, project of assigned ones and filters', async () => {
    const fx = createFixture();
    await fx.service.syncConnection('conn-1');
    await fx.service.syncConnection('conn-2');
    fx.liveServices.set('svc-1', {
      id: 'svc-1',
      projectId: 'project-1',
      slug: 'api',
      name: 'api',
      source: null,
    });
    await fx.repositories.update(fx.byExternal('r1')!.id, {
      status: 'assigned',
      projectId: 'project-1',
      serviceId: 'svc-1',
    });

    const all = await fx.service.listCatalog('org-1');
    expect(all.map((entry) => entry.fullName)).toEqual(['acme/api', 'acme/lab', 'acme/web']);
    expect(all[0]).toMatchObject({
      connectionName: 'conn-1',
      project: { id: 'project-1', name: 'Shop', slug: 'shop' },
    });
    expect(all[1].project).toBeNull();

    expect((await fx.service.listCatalog('org-1', { status: 'assigned' })).length).toBe(1);
    expect((await fx.service.listCatalog('org-1', { connectionId: 'conn-2' })).length).toBe(1);
    expect((await fx.service.listCatalog('org-1', { search: 'WE' })).map((e) => e.name)).toEqual([
      'web',
    ]);
    expect(await fx.service.listCatalog('org-2')).toEqual([]);
  });

  it('serviceDeleted releases the repository, keeping a disconnected one disconnected', async () => {
    const fx = createFixture();
    await fx.service.syncConnection('conn-1');
    const assigned = { projectId: 'project-1' };
    await fx.repositories.update(fx.byExternal('r1')!.id, {
      ...assigned,
      status: 'assigned',
      serviceId: 'svc-1',
    });
    await fx.repositories.update(fx.byExternal('r2')!.id, {
      ...assigned,
      status: 'disconnected',
      serviceId: 'svc-2',
    });

    await fx.service.serviceDeleted('svc-1');
    await fx.service.serviceDeleted('svc-2');
    await fx.service.serviceDeleted('unknown');

    expect(fx.byExternal('r1')).toMatchObject({
      status: 'available',
      projectId: null,
      serviceId: null,
    });
    expect(fx.byExternal('r2')).toMatchObject({
      status: 'disconnected',
      projectId: null,
      serviceId: null,
    });
  });

  it('projectDeleted releases every repository of the project only', async () => {
    const fx = createFixture();
    await fx.service.syncConnection('conn-1');
    await fx.repositories.update(fx.byExternal('r1')!.id, {
      status: 'assigned',
      projectId: 'project-1',
      serviceId: 'svc-1',
    });
    await fx.repositories.update(fx.byExternal('r2')!.id, {
      status: 'assigned',
      projectId: 'project-2',
      serviceId: 'svc-2',
    });

    await fx.service.projectDeleted('project-1');

    expect(fx.byExternal('r1')).toMatchObject({
      status: 'available',
      projectId: null,
      serviceId: null,
    });
    expect(fx.byExternal('r2')).toMatchObject({ status: 'assigned', projectId: 'project-2' });
  });

  it('connectionRemoved publishes repository.disconnected for assigned repositories only', async () => {
    const fx = createFixture();
    await fx.service.syncConnection('conn-1');
    await fx.repositories.update(fx.byExternal('r1')!.id, {
      status: 'assigned',
      projectId: 'project-1',
      serviceId: 'svc-1',
    });
    fx.events.clear();

    await fx.service.connectionRemoved({ id: 'conn-1' });
    await fx.service.connectionRemoved({ id: 'conn-1' });

    expect(fx.events.ofType('git_provider.repository.disconnected').map((e) => e.payload)).toEqual([
      expect.objectContaining({ fullName: 'acme/api', reason: 'connection_removed' }),
    ]);
  });

  it('connectionRemoved disconnects every repository of the connection only', async () => {
    const fx = createFixture();
    await fx.service.syncConnection('conn-1');
    await fx.service.syncConnection('conn-2');

    await fx.service.connectionRemoved({ id: 'conn-1' });

    expect(fx.byExternal('r1', 'conn-1')?.status).toBe('disconnected');
    expect(fx.byExternal('r2', 'conn-1')?.status).toBe('disconnected');
    expect(fx.byExternal('r9', 'conn-2')?.status).toBe('available');
  });
});

describe('GitRepositoryService webhook handlers', () => {
  const event = (
    action: RepositoryChangedEvent['action'],
    repository: Partial<RepositoryChangedEvent['repository']> = {},
  ): RepositoryChangedEvent => ({
    type: 'repository',
    installationExternalId: '1001',
    action,
    repository: {
      externalId: 'r1',
      fullName: 'acme/api',
      defaultBranch: 'main',
      archived: false,
      private: true,
      ...repository,
    },
  });

  let fx: Fixture;
  let handlers: ReturnType<GitRepositoryService['eventHandlers']>;
  const push = vi.fn();
  beforeEach(async () => {
    fx = createFixture();
    await fx.service.syncConnection('conn-1');
    handlers = fx.service.eventHandlers({ push });
  });
  const connection = () => fx.connections.rows[0] as never;

  it('repositoriesChanged syncs that connection', async () => {
    fx.provider.setRepositories('1001', [remote('r1', 'api'), remote('r3', 'new')]);
    await handlers.repositoriesChanged(connection(), {
      type: 'repositories_changed',
      installationExternalId: '1001',
      added: [],
      removed: [],
    });
    expect(fx.byExternal('r3')?.status).toBe('available');
  });

  it('renamed updates names and the url', async () => {
    await handlers.repositoryChanged(connection(), event('renamed', { fullName: 'acme/gateway' }));
    expect(fx.byExternal('r1')).toMatchObject({
      fullName: 'acme/gateway',
      name: 'gateway',
      owner: 'acme',
      htmlUrl: 'https://github.test/acme/gateway',
    });
  });

  it('archived and unarchived toggle archived', async () => {
    await handlers.repositoryChanged(connection(), event('archived', { archived: true }));
    expect(fx.byExternal('r1')?.archived).toBe(true);
    await handlers.repositoryChanged(connection(), event('unarchived'));
    expect(fx.byExternal('r1')?.archived).toBe(false);
  });

  it('privatized and publicized toggle private', async () => {
    await handlers.repositoryChanged(connection(), event('publicized'));
    expect(fx.byExternal('r1')?.private).toBe(false);
    await handlers.repositoryChanged(connection(), event('privatized'));
    expect(fx.byExternal('r1')?.private).toBe(true);
  });

  it('deleted and transferred disconnect', async () => {
    await handlers.repositoryChanged(connection(), event('deleted'));
    await handlers.repositoryChanged(connection(), event('transferred', { externalId: 'r2' }));
    expect(fx.byExternal('r1')?.status).toBe('disconnected');
    expect(fx.byExternal('r2')?.status).toBe('disconnected');
  });

  it('deleted and transferred publish repository.disconnected for assigned repositories', async () => {
    for (const externalId of ['r1', 'r2']) {
      await fx.repositories.update(fx.byExternal(externalId)!.id, {
        status: 'assigned',
        projectId: 'project-1',
        serviceId: `svc-${externalId}`,
      });
    }
    await handlers.repositoryChanged(connection(), event('deleted'));
    await handlers.repositoryChanged(connection(), event('transferred', { externalId: 'r2' }));
    await handlers.repositoryChanged(connection(), event('deleted'));

    expect(
      fx.events
        .ofType('git_provider.repository.disconnected')
        .map((e) => [e.payload.fullName, e.payload.reason]),
    ).toEqual([
      ['acme/api', 'deleted'],
      ['acme/web', 'transferred'],
    ]);
  });

  it('archiving publishes nothing', async () => {
    await handlers.repositoryChanged(connection(), event('archived'));
    expect(fx.events.events).toEqual([]);
  });

  it('ignores repositories that are not in the catalog and does not rewrite unchanged rows', async () => {
    fx.repositories.writes = 0;
    await handlers.repositoryChanged(connection(), event('archived', { externalId: 'nope' }));
    await handlers.repositoryChanged(connection(), event('publicized'));
    await handlers.repositoryChanged(connection(), event('publicized'));
    expect(fx.repositories.writes).toBe(1);
  });

  it('connectionRemoved disconnects and push goes to the fallback', async () => {
    await handlers.connectionRemoved?.(connection());
    expect(fx.repositories.rows.every((row) => row.status === 'disconnected')).toBe(true);

    const pushEvent = { type: 'push' } as never;
    await handlers.push(connection(), pushEvent);
    expect(push).toHaveBeenCalledWith(connection(), pushEvent);
  });
});
