import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RecordingEventBus } from '#lib/server/events/testing';
import { CodeReportServiceDomain } from '#modules/code-report/domain/code-report-service.domain';

/** A real `CodeReportService` over in-memory fakes: the mocked services of server.test.ts hid the bug. */
const world = vi.hoisted(() => ({
  rows: [] as unknown[],
  events: null as unknown,
  service: null as unknown,
  deleteAnalyses: vi.fn(async () => {}),
  link: vi.fn(),
  unassign: vi.fn(),
  findByService: vi.fn(),
  permission: vi.fn(),
  repositoriesAllowed: vi.fn(),
  available: vi.fn(),
  connections: vi.fn(),
}));

vi.mock('#modules/code-report', async () => {
  const { CodeReportService } =
    await import('#modules/code-report/application/code-report.service');
  const { RecordingEventBus } = await import('#lib/server/events/testing');
  const events = new RecordingEventBus();
  const repository = {
    findById: async (id: string) =>
      (world.rows as { id: string }[]).find((row) => row.id === id) ?? null,
    findBySlug: async (projectId: string, slug: string) =>
      (world.rows as { projectId: string; slug: string }[]).find(
        (row) => row.projectId === projectId && row.slug === slug,
      ) ?? null,
    findBySlugGlobal: async (slug: string) =>
      (world.rows as { slug: string }[]).find((row) => row.slug === slug) ?? null,
    deleteById: async (id: string) => {
      world.rows = (world.rows as { id: string }[]).filter((row) => row.id !== id);
    },
  };
  // like the real ProjectService: the project is looked up by slug, an id is "not found"
  const projects = {
    getProjectBySlug: async (slug: string) => {
      if (slug !== 'shop') throw new Error('Project not found');
      return { id: 'project-1', slug: 'shop', organization: { id: 'org-1' } };
    },
    getProject: async () => ({ id: 'project-1', slug: 'shop', organization: { id: 'org-1' } }),
  };
  world.events = events;
  world.service = new CodeReportService(
    repository as never,
    projects as never,
    { deleteAllByService: world.deleteAnalyses },
    events,
  );
  return { codeReportService: world.service, codeReportAnalysisService: {} };
});
vi.mock('#modules/projects', () => ({
  projectService: {
    getProjectBySlug: async (slug: string) => {
      if (slug !== 'shop') throw new Error('Project not found');
      return { id: 'project-1', slug: 'shop', organization: { id: 'org-1' } };
    },
  },
}));
vi.mock('#modules/auth', () => ({ cancanService: { canSessionUser: world.permission } }));
vi.mock('#modules/git-providers', () => ({
  ANALYSIS_TOOLS: [],
  analysisSettingsService: {},
  analysisWorkersEnabled: () => true,
  gitConnectionService: { listByOrganization: world.connections },
  gitRepositoryService: { findByService: world.findByService },
  manualAnalysisService: {},
  repositoryAssignmentService: {
    unassign: world.unassign,
    linkExistingService: world.link,
    listAvailableForProject: world.available,
  },
}));
vi.mock('#lib/server/git-connections', () => ({
  canManageConnections: async () => true,
  canManageProjectRepositories: world.repositoriesAllowed,
  repositoryErrorCode: (error: unknown) => {
    if (error && typeof error === 'object' && 'code' in error) return String(error.code);
    throw error;
  },
}));
vi.mock('#lib/server/monitoring/service-monitors', () => ({
  loadServiceMonitors: async () => null,
}));

import { actions } from './+page.server';

const SOURCE = { provider: 'github', connectionId: 'c-1', repositoryId: 'r-1' };
const params = { org: 'acme', slug: 'shop', serviceSlug: 'api' };
const call = (extra: Record<string, unknown> = {}) =>
  ({ params, locals: { user: { id: 'user' } }, ...extra }) as never;

beforeEach(() => {
  vi.clearAllMocks();
  world.rows = [];
  (world.events as RecordingEventBus).clear();
  world.permission.mockResolvedValue(true);
  world.repositoriesAllowed.mockResolvedValue(true);
});

describe('deleteService action', () => {
  it.each([
    ['without source (CLI)', null],
    ['with source (connected repository)', SOURCE],
  ])('deletes a service %s instead of failing with "Project not found"', async (_label, source) => {
    world.rows.push(
      new CodeReportServiceDomain({
        id: 'svc-1',
        projectId: 'project-1',
        slug: 'api',
        name: 'API',
        source,
      }),
    );

    await expect(actions.deleteService(call())).rejects.toMatchObject({
      status: 303,
      location: '/org/acme/projects/shop/code-report/services',
    });

    expect(world.rows).toEqual([]);
    expect(world.deleteAnalyses).toHaveBeenCalledWith('svc-1');
    expect((world.events as RecordingEventBus).ofType('code_report.service.deleted')).toHaveLength(
      1,
    );
  });

  it('reports a missing service, not a missing project', async () => {
    const result = await actions.deleteService(call());
    expect(result).toMatchObject({ status: 400, data: { error: 'Service not found' } });
  });
});

describe('linkRepository action', () => {
  const form = (entries: Record<string, string>) => {
    const data = new FormData();
    for (const [key, value] of Object.entries(entries)) data.set(key, value);
    return call({ request: new Request('http://localhost/x', { method: 'POST', body: data }) });
  };
  const addService = (source: unknown = null) =>
    world.rows.push(
      new CodeReportServiceDomain({
        id: 'svc-1',
        projectId: 'project-1',
        slug: 'api',
        name: 'API',
        source,
      }),
    );

  it('links the service to the chosen repository for the signed-in user', async () => {
    addService();
    world.link.mockResolvedValue({ analysisQueued: true });
    const result = await actions.linkRepository(form({ repositoryId: 'repo-1' }));
    expect(world.link).toHaveBeenCalledExactlyOnceWith('project-1', 'svc-1', 'repo-1', 'user');
    expect(result).toMatchObject({ repositoryLinked: true, analysisQueued: true });
    expect(world.repositoriesAllowed).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'create',
    );
  });

  it('needs the repositories:create permission', async () => {
    addService();
    world.repositoriesAllowed.mockResolvedValue(false);
    const result = await actions.linkRepository(form({ repositoryId: 'repo-1' }));
    expect(result).toMatchObject({ status: 403, data: { linkError: 'forbidden' } });
    expect(world.link).not.toHaveBeenCalled();
  });

  it('asks for a repository and for an existing service', async () => {
    addService();
    expect(await actions.linkRepository(form({}))).toMatchObject({
      status: 400,
      data: { linkError: 'no_selection' },
    });
    world.rows = [];
    expect(await actions.linkRepository(form({ repositoryId: 'repo-1' }))).toMatchObject({
      status: 404,
      data: { linkError: 'service_not_found' },
    });
    expect(world.link).not.toHaveBeenCalled();
  });

  it('turns the short codes of the service into form errors', async () => {
    addService(SOURCE);
    world.link.mockRejectedValue(Object.assign(new Error('x'), { code: 'service_has_source' }));
    expect(await actions.linkRepository(form({ repositoryId: 'repo-1' }))).toMatchObject({
      status: 400,
      data: { linkError: 'service_has_source' },
    });
  });
});
