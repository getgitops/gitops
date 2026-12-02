import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RecordingEventBus } from '#lib/server/events/testing';
import type { GitConnectionRow } from '../domain/git-connection.domain';
import type { GitRepositoryRow } from '../domain/git-repository.domain';
import {
  InMemoryGitConnectionRepository,
  InMemoryGitRepositoryRepository,
} from '../infrastructure/repositories/in-memory.repositories';
import type { ProjectRef, ServiceGateway, ServiceRef, ServiceSource } from './ports';
import { RepositoryAssignmentService } from './repository-assignment.service';

class FakeServices implements ServiceGateway {
  rows: ServiceRef[] = [];
  deleted: string[] = [];
  private ids = 0;

  async find(id: string) {
    return this.rows.find((row) => row.id === id) ?? null;
  }
  normalizeSlug(value: string) {
    return value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  }
  async slugTaken(slug: string) {
    return this.rows.some((row) => row.slug === slug);
  }
  async create(input: {
    projectId: string;
    name: string;
    slug: string;
    source: ServiceSource;
    tools?: string[];
  }) {
    const id = `svc-${++this.ids}`;
    this.rows.push({
      id,
      projectId: input.projectId,
      slug: input.slug,
      name: input.name,
      source: input.source,
      tools: input.tools,
    });
    return { id, slug: input.slug };
  }
  async setSource(id: string, source: ServiceSource | null) {
    const row = this.rows.find((candidate) => candidate.id === id);
    if (!row) throw new Error('Service not found');
    row.source = source;
  }
  async delete(id: string) {
    this.deleted.push(id);
    this.rows = this.rows.filter((row) => row.id !== id);
  }
}

const projects: Record<string, ProjectRef> = {
  'project-1': { id: 'project-1', name: 'Shop', slug: 'shop', organizationId: 'org-1' },
  'project-2': { id: 'project-2', name: 'Blog', slug: 'blog', organizationId: 'org-1' },
  'project-x': { id: 'project-x', name: 'Other', slug: 'other', organizationId: 'org-2' },
};

const repo = (
  id: string,
  name: string,
  extra: Partial<GitRepositoryRow> = {},
): GitRepositoryRow => ({
  id,
  organizationId: 'org-1',
  connectionId: 'conn-1',
  provider: 'github',
  externalId: `ext-${id}`,
  fullName: `acme/${name}`,
  name,
  owner: 'acme',
  defaultBranch: 'main',
  private: true,
  archived: false,
  htmlUrl: `https://github.test/acme/${name}`,
  status: 'available',
  projectId: null,
  serviceId: null,
  lastSyncedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...extra,
});

const connection = (
  id: string,
  status: GitConnectionRow['status'] = 'active',
): GitConnectionRow => ({
  id,
  organizationId: 'org-1',
  provider: 'github',
  name: id,
  externalId: id,
  accountLogin: id,
  accountType: 'organization',
  repositorySelection: 'all',
  status,
  createdBy: 'user-1',
  lastSyncedAt: null,
  lastError: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});

function createFixture() {
  const connections = new InMemoryGitConnectionRepository();
  connections.rows.push(connection('conn-1'), connection('conn-suspended', 'suspended'));
  const repositories = new InMemoryGitRepositoryRepository();
  repositories.rows.push(
    repo('a', 'api'),
    repo('b', 'web'),
    repo('c', 'api', { fullName: 'acme-labs/api', connectionId: 'conn-1' }),
    repo('d', 'old', { archived: true }),
    repo('e', 'foreign', { organizationId: 'org-2' }),
    repo('f', 'taken', { status: 'assigned', projectId: 'project-2', serviceId: 'svc-x' }),
    repo('g', 'paused', { connectionId: 'conn-suspended' }),
  );
  const services = new FakeServices();
  services.rows.push({
    id: 'svc-x',
    projectId: 'project-2',
    slug: 'taken',
    name: 'taken',
    source: null,
  });
  const onAssigned = vi.fn();
  const events = new RecordingEventBus();
  const service = new RepositoryAssignmentService(
    connections,
    repositories,
    services,
    { find: async (id) => projects[id] ?? null },
    onAssigned,
    async (organizationId) => (organizationId === 'org-1' ? ['trivy', 'gitleaks'] : ['trivy']),
    events,
  );
  return { repositories, services, service, onAssigned, events };
}

describe('RepositoryAssignmentService', () => {
  let fx: ReturnType<typeof createFixture>;
  beforeEach(() => {
    fx = createFixture();
  });
  const row = (id: string) => fx.repositories.rows.find((candidate) => candidate.id === id)!;

  it('lists available, non-archived repositories of active connections of the organization', async () => {
    const list = await fx.service.listAvailableForProject('org-1', 'project-1');
    expect(list.map((entry) => entry.id).sort()).toEqual(['a', 'b', 'c']);
    expect(await fx.service.listAvailableForProject('org-2', 'project-1')).toEqual([]);
  });

  it('copies the default tools of the organization into the new service', async () => {
    await fx.service.assignToProject({
      projectId: 'project-1',
      repositoryIds: ['a'],
      actorUserId: 'user-1',
    });
    expect(fx.services.rows.find((candidate) => candidate.slug === 'api')?.tools).toEqual([
      'trivy',
      'gitleaks',
    ]);
  });

  it('creates a service per repository with a globally unique slug', async () => {
    fx.services.rows.push({
      id: 'svc-other',
      projectId: 'project-2',
      slug: 'api',
      name: 'api',
      source: null,
    });

    const result = await fx.service.assignToProject({
      projectId: 'project-1',
      repositoryIds: ['a', 'c', 'b'],
      actorUserId: 'user-1',
    });

    expect(result.failed).toEqual([]);
    expect(result.created.map((c) => [c.repositoryId, c.slug, c.slugAdjusted])).toEqual([
      ['a', 'api-2', true],
      ['c', 'api-3', true],
      ['b', 'web', false],
    ]);
    expect(row('a')).toMatchObject({
      status: 'assigned',
      projectId: 'project-1',
      serviceId: result.created[0].serviceId,
    });
    const created = fx.services.rows.find((s) => s.id === result.created[0].serviceId)!;
    expect(created).toMatchObject({
      projectId: 'project-1',
      name: 'api',
      source: { provider: 'github', connectionId: 'conn-1', repositoryId: 'a' },
    });
  });

  it('calls onAssigned once per successful assignment', async () => {
    await fx.service.assignToProject({
      projectId: 'project-1',
      repositoryIds: ['a', 'f'],
      actorUserId: 'user-1',
    });
    expect(fx.onAssigned).toHaveBeenCalledTimes(1);
    expect(fx.onAssigned).toHaveBeenCalledWith({
      organizationId: 'org-1',
      projectId: 'project-1',
      serviceId: expect.any(String),
      repositoryId: 'a',
      connectionId: 'conn-1',
      provider: 'github',
      defaultBranch: 'main',
    });
  });

  it('reports per repository whether its initial analysis was queued', async () => {
    fx.onAssigned.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const result = await fx.service.assignToProject({
      projectId: 'project-1',
      repositoryIds: ['a', 'b'],
      actorUserId: 'user-1',
    });
    expect(result.created.map((c) => c.analysisQueued)).toEqual([true, false]);
  });

  it('fails per repository and keeps going', async () => {
    const result = await fx.service.assignToProject({
      projectId: 'project-1',
      repositoryIds: ['e', 'f', 'g', 'missing', 'b'],
      actorUserId: 'user-1',
    });
    expect(result.failed).toEqual([
      { repositoryId: 'e', code: 'not_found' },
      { repositoryId: 'f', code: 'not_available' },
      { repositoryId: 'g', code: 'not_available' },
      { repositoryId: 'missing', code: 'not_found' },
    ]);
    expect(result.created.map((c) => c.repositoryId)).toEqual(['b']);
    expect(row('e').status).toBe('available');
  });

  it('refuses a project of another organization and unknown projects', async () => {
    const foreign = await fx.service.assignToProject({
      projectId: 'project-x',
      repositoryIds: ['a'],
      actorUserId: 'user-1',
    });
    expect(foreign.failed).toEqual([{ repositoryId: 'a', code: 'not_found' }]);
    await expect(
      fx.service.assignToProject({ projectId: 'nope', repositoryIds: ['a'], actorUserId: 'u' }),
    ).rejects.toMatchObject({ code: 'project_not_found' });
  });

  it('never gives the same repository to two concurrent requests', async () => {
    const [first, second] = await Promise.all([
      fx.service.assignToProject({
        projectId: 'project-1',
        repositoryIds: ['a'],
        actorUserId: 'u',
      }),
      fx.service.assignToProject({
        projectId: 'project-2',
        repositoryIds: ['a'],
        actorUserId: 'u',
      }),
    ]);
    expect(first.created).toHaveLength(1);
    expect(second.failed).toEqual([{ repositoryId: 'a', code: 'not_available' }]);
  });

  it('links a repository to an existing service of the project without a source', async () => {
    fx.services.rows.push({
      id: 'svc-own',
      projectId: 'project-1',
      slug: 'legacy',
      name: 'legacy',
      source: null,
    });
    const result = await fx.service.assignToProject({
      projectId: 'project-1',
      repositoryIds: ['a'],
      actorUserId: 'u',
      serviceId: 'svc-own',
    });
    expect(result.created).toEqual([
      { repositoryId: 'a', serviceId: 'svc-own', slug: 'legacy', slugAdjusted: false, analysisQueued: false },
    ]);
    expect(fx.services.rows.find((s) => s.id === 'svc-own')?.source).toMatchObject({
      repositoryId: 'a',
    });
    expect(row('a')).toMatchObject({ status: 'assigned', serviceId: 'svc-own' });
  });

  it('refuses to link services of other projects or already linked ones', async () => {
    const other = await fx.service.assignToProject({
      projectId: 'project-1',
      repositoryIds: ['a'],
      actorUserId: 'u',
      serviceId: 'svc-x',
    });
    expect(other.failed).toEqual([{ repositoryId: 'a', code: 'service_not_found' }]);

    fx.services.rows.push({
      id: 'svc-linked',
      projectId: 'project-1',
      slug: 'linked',
      name: 'linked',
      source: { provider: 'github', connectionId: 'conn-1', repositoryId: 'z' },
    });
    const linked = await fx.service.assignToProject({
      projectId: 'project-1',
      repositoryIds: ['a'],
      actorUserId: 'u',
      serviceId: 'svc-linked',
    });
    expect(linked.failed).toEqual([{ repositoryId: 'a', code: 'service_linked' }]);

    await expect(
      fx.service.assignToProject({
        projectId: 'project-1',
        repositoryIds: ['a', 'b'],
        actorUserId: 'u',
        serviceId: 'svc-linked',
      }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
  });

  it('publishes repository.assigned per repository, scoped to the project, after the write', async () => {
    const { created } = await fx.service.assignToProject({
      projectId: 'project-1',
      repositoryIds: ['a', 'b', 'e', 'f'],
      actorUserId: 'u',
    });

    // `e` (other organization) and `f` (already taken) failed: no event for them
    expect(fx.events.types()).toEqual([
      'git_provider.repository.assigned',
      'git_provider.repository.assigned',
    ]);
    const [first] = fx.events.ofType('git_provider.repository.assigned');
    expect(first.scope).toEqual({ organizationId: 'org-1', projectId: 'project-1' });
    expect(first.payload).toEqual({
      repositoryId: 'a',
      connectionId: 'conn-1',
      provider: 'github',
      fullName: 'acme/api',
      name: 'api',
      projectId: 'project-1',
      serviceId: created[0].serviceId,
    });
    expect(row('a').status).toBe('assigned');
  });

  it('publishes repository.assigned when linking to an existing service', async () => {
    fx.services.rows.push({
      id: 'svc-linked',
      projectId: 'project-1',
      slug: 'l',
      name: 'l',
      source: null,
    });
    await fx.service.assignToProject({
      projectId: 'project-1',
      repositoryIds: ['a'],
      actorUserId: 'u',
      serviceId: 'svc-linked',
    });
    expect(fx.events.ofType('git_provider.repository.assigned')[0].payload.serviceId).toBe(
      'svc-linked',
    );
  });

  it('publishes nothing when the assignment fails', async () => {
    await fx.service.assignToProject({
      projectId: 'project-1',
      repositoryIds: ['f'],
      actorUserId: 'u',
    });
    await expect(
      fx.service.assignToProject({ projectId: 'nope', repositoryIds: ['a'], actorUserId: 'u' }),
    ).rejects.toBeDefined();
    expect(fx.events.events).toEqual([]);
  });

  it('publishes repository.unassigned with the project it belonged to', async () => {
    await fx.service.assignToProject({
      projectId: 'project-1',
      repositoryIds: ['a'],
      actorUserId: 'u',
    });
    fx.events.clear();

    await fx.service.unassign({ projectId: 'project-1', repositoryId: 'a', deleteService: true });

    const [event] = fx.events.ofType('git_provider.repository.unassigned');
    expect(event.scope).toEqual({ organizationId: 'org-1', projectId: 'project-1' });
    expect(event.payload).toMatchObject({
      repositoryId: 'a',
      projectId: 'project-1',
      fullName: 'acme/api',
      serviceDeleted: true,
    });
  });

  it('does not publish repository.unassigned when it is refused', async () => {
    await expect(
      fx.service.unassign({ projectId: 'project-1', repositoryId: 'f', deleteService: false }),
    ).rejects.toBeDefined();
    expect(fx.events.events).toEqual([]);
  });

  it('unassign keeps the service but drops its source', async () => {
    const { created } = await fx.service.assignToProject({
      projectId: 'project-1',
      repositoryIds: ['a'],
      actorUserId: 'u',
    });
    await fx.service.unassign({ projectId: 'project-1', repositoryId: 'a', deleteService: false });

    expect(row('a')).toMatchObject({ status: 'available', projectId: null, serviceId: null });
    expect(fx.services.rows.find((s) => s.id === created[0].serviceId)?.source).toBeNull();
    expect(fx.services.deleted).toEqual([]);
  });

  it('unassign can delete the service', async () => {
    const { created } = await fx.service.assignToProject({
      projectId: 'project-1',
      repositoryIds: ['a'],
      actorUserId: 'u',
    });
    await fx.service.unassign({ projectId: 'project-1', repositoryId: 'a', deleteService: true });

    expect(fx.services.deleted).toEqual([created[0].serviceId]);
    expect(row('a').status).toBe('available');
  });

  it('unassign refuses repositories of another project and keeps disconnected ones disconnected', async () => {
    await expect(
      fx.service.unassign({ projectId: 'project-1', repositoryId: 'f', deleteService: false }),
    ).rejects.toMatchObject({ code: 'not_found' });

    await fx.repositories.update('f', { status: 'disconnected' });
    await fx.service.unassign({ projectId: 'project-2', repositoryId: 'f', deleteService: false });
    expect(row('f')).toMatchObject({ status: 'disconnected', projectId: null, serviceId: null });
  });
});
