import { beforeEach, describe, expect, it, vi } from 'vitest';
import { load } from './+page.server';

const mocks = vi.hoisted(() => ({
  permission: vi.fn(),
  service: vi.fn(),
  overview: vi.fn(),
  runRows: vi.fn(),
  weights: vi.fn(),
  orgRead: vi.fn(),
  repository: vi.fn(),
  defaults: vi.fn(),
  effective: vi.fn(),
  canRepositories: vi.fn(),
  available: vi.fn(),
}));
vi.mock('#modules/code-report', () => ({
  codeReportService: {
    getByProjectIdAndSlug: mocks.service,
    getRiskWeightsByProjectId: mocks.weights,
    normalizeSlug: (value: string) =>
      value
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-'),
  },
  codeReportAnalysisService: { getServiceOverview: mocks.overview, listRunRows: mocks.runRows },
}));
vi.mock('#modules/git-providers', () => ({
  ANALYSIS_TOOLS: ['trivy', 'syft', 'gitleaks'],
  analysisSettingsService: {
    getOrganizationDefaults: mocks.defaults,
    effectiveForService: mocks.effective,
  },
  gitRepositoryService: { findByService: mocks.repository },
  gitConnectionService: {
    listByOrganization: async () => [{ id: 'conn', name: 'acme', status: 'active' }],
  },
  repositoryAssignmentService: { listAvailableForProject: mocks.available },
  suggestRepositoryForService: (
    normalize: (value: string) => string,
    service: { slug: string },
    repositories: { name: string }[],
  ) => repositories.find((repository) => normalize(repository.name) === service.slug) ?? null,
  manualAnalysisService: {},
  analysisWorkersEnabled: () => true,
}));
vi.mock('#lib/server/git-connections', () => ({
  canManageConnections: mocks.orgRead,
  canManageProjectRepositories: mocks.canRepositories,
  repositoryErrorCode: (error: unknown) => {
    throw error;
  },
}));
vi.mock('#modules/projects', () => ({ projectService: {} }));
vi.mock('#modules/auth', () => ({ cancanService: { canSessionUser: mocks.permission } }));
vi.mock('#lib/server/monitoring/service-monitors', () => ({
  loadServiceMonitors: async () => null,
}));

const logger = { debug: vi.fn(), error: vi.fn() };
const event = () =>
  ({
    parent: async () => ({ project: { id: 'project', organization: { id: 'org' } } }),
    params: { serviceSlug: 'api' },
    url: new URL('http://localhost/org/o/projects/p/code-report/services/api'),
    locals: { user: { id: 'user' }, logger },
  }) as never;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.permission.mockResolvedValue(true);
  mocks.orgRead.mockResolvedValue(true);
  mocks.repository.mockResolvedValue(null);
  mocks.canRepositories.mockResolvedValue(false);
  mocks.available.mockResolvedValue([]);
  mocks.defaults.mockResolvedValue({ branches: [], tools: ['trivy'] });
  mocks.effective.mockResolvedValue({
    autoAnalyze: true,
    branches: [],
    tools: ['trivy'],
    branchesSource: 'organization',
  });
  mocks.service.mockResolvedValue({ id: 'service', tools: ['custom'] });
  mocks.weights.mockResolvedValue({ critical: 10, high: 6, medium: 3, low: 1 });
  mocks.runRows.mockResolvedValue([]);
  mocks.overview.mockResolvedValue({
    latestAnalysis: { id: 'current' },
    latestByTool: { trivy: { id: 'current' } },
    analysisHistory: [{ id: 'old', result: null, visualizationSummary: {} }],
  });
});

describe('service detail loader', () => {
  it('loads analyses once, preserves permissions and includes missing tools', async () => {
    const result = await load(event());
    expect(mocks.overview).toHaveBeenCalledExactlyOnceWith('service');
    expect(result.analysisHistory).toHaveLength(1);
    expect(result.latestByTool).toMatchObject({
      trivy: { id: 'current' },
      syft: null,
      sbom: null,
      gitleaks: null,
      custom: null,
    });
    expect(result).toMatchObject({ canCreate: true, canDelete: true });
    expect(logger.debug).toHaveBeenCalledWith(
      expect.objectContaining({
        historyEntries: 1,
        durationMs: expect.any(Number),
      }),
      'code report service detail loaded',
    );
  });

  it('does not load report data when read permission is denied', async () => {
    mocks.permission.mockResolvedValueOnce(false);
    await expect(load(event())).rejects.toMatchObject({ status: 403 });
    expect(mocks.overview).not.toHaveBeenCalled();
    expect(mocks.service).not.toHaveBeenCalled();
  });

  it('returns 404 only for missing services and exposes infrastructure failures', async () => {
    mocks.service.mockRejectedValueOnce(new Error('Service not found'));
    await expect(load(event())).rejects.toMatchObject({ status: 404 });
    mocks.service.mockRejectedValueOnce(new Error('Disk failure'));
    await expect(load(event())).rejects.toThrow('Disk failure');
    mocks.overview.mockRejectedValueOnce(new Error('Cache failure'));
    await expect(load(event())).rejects.toThrow('Cache failure');
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ serviceId: 'service' }),
      'code report service detail failed',
    );
  });

  it('has no settings tab data for services without a source', async () => {
    const result = await load(event());
    expect(result.analysis).toBeNull();
    expect(mocks.defaults).not.toHaveBeenCalled();
  });

  it('offers the available repositories and a suggestion to a service without a source', async () => {
    mocks.service.mockResolvedValue({ id: 'service', slug: 'api', name: 'API', tools: [] });
    mocks.canRepositories.mockResolvedValue(true);
    mocks.available.mockResolvedValue([
      {
        id: 'r1',
        connectionId: 'conn',
        fullName: 'acme/web',
        name: 'web',
        private: true,
        defaultBranch: 'main',
      },
      {
        id: 'r2',
        connectionId: 'conn',
        fullName: 'acme/api',
        name: 'api',
        private: false,
        defaultBranch: 'dev',
      },
    ]);
    const result = await load(event());
    expect(mocks.available).toHaveBeenCalledWith('org', 'project');
    expect(result.linking).toMatchObject({
      canLink: true,
      suggestedId: 'r2',
      connections: [{ id: 'conn', name: 'acme' }],
    });
    expect(result.linking?.repositories.map((repository) => repository.id)).toEqual(['r1', 'r2']);
  });

  it('is read-only without the repositories permission and has no linking for connected services', async () => {
    mocks.service.mockResolvedValue({ id: 'service', slug: 'api', name: 'API', tools: [] });
    const readOnly = await load(event());
    expect(readOnly.linking).toMatchObject({ canLink: false, repositories: [], suggestedId: null });
    expect(mocks.available).not.toHaveBeenCalled();

    mocks.service.mockResolvedValue({ id: 'service', tools: [], source: { type: 'repository' } });
    mocks.repository.mockResolvedValue({ id: 'repo', defaultBranch: 'main', status: 'active' });
    expect((await load(event())).linking).toBeNull();
  });

  it('exposes effective settings, the repository default branch and the requested tab', async () => {
    mocks.service.mockResolvedValue({ id: 'service', tools: [], source: { type: 'repository' } });
    mocks.repository.mockResolvedValue({ id: 'repo', defaultBranch: 'main', status: 'active' });
    mocks.defaults.mockResolvedValue({ branches: ['main', 'release/*'], tools: ['trivy'] });
    mocks.effective.mockResolvedValue({
      autoAnalyze: true,
      branches: ['main', 'release/*'],
      tools: ['trivy'],
      branchesSource: 'organization',
    });
    const base = event() as { url: URL };
    base.url = new URL('http://localhost/x?tab=settings');
    const result = await load(base as never);
    expect(result.tab).toBe('settings');
    expect(result.analysis).toMatchObject({
      defaultBranch: 'main',
      organizationBranches: ['main', 'release/*'],
      effective: { branchesSource: 'organization' },
      canReadOrganization: true,
      override: null,
    });

    mocks.orgRead.mockResolvedValue(false);
    expect((await load(event())).analysis?.canReadOrganization).toBe(false);
  });
});
