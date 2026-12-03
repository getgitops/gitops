import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CodeReportAnalysisEntity } from '#lib/database/schemas';
import { buildStoredSummary } from '#lib/code-report/analysis-summary';
import { InMemoryGitDb } from '#lib/server/gitdb/testing';

// the real analysis service over an in-memory GitDB, with a store that counts its reads
const world = vi.hoisted(() => ({
  db: null as unknown,
  results: null as unknown,
  service: null as unknown,
}));

vi.mock('#lib/server/gitdb', () => ({ getGitDb: () => world.db }));
vi.mock('#modules/auth', () => ({
  cancanService: { canSessionUser: async () => true },
  apiKeysService: { listActiveApiKeysByProject: async () => [] },
}));
vi.mock('#modules/monitoring', () => ({ monitorService: {}, monitoringRuntime: {} }));
vi.mock('#modules/vault', () => ({ vaultService: {} }));
vi.mock('#modules/code-report', () => ({
  get codeReportAnalysisService() {
    return world.service;
  },
  codeReportService: {
    listByProject: async () => [{ id: 's1', slug: 'api', name: 'API', projectId: 'p1' }],
    getRiskWeightsByProjectId: async () => ({ critical: 10, high: 6, medium: 3, low: 1 }),
    calculateRiskScore: () => 0,
  },
}));

const { CodeReportAnalysisService } =
  await import('#modules/code-report/application/code-report-analysis.service');
const { CodeReportAnalysisRepository } =
  await import('#modules/code-report/infrastructure/repositories/code-report-analysis.repository');
const { InMemoryAnalysisResultStore } =
  await import('#modules/code-report/infrastructure/analysis-results/in-memory-analysis-result-store');
const { load: loadHistory } = await import('./+page.server');
const { load: loadDetail } = await import('./[analysisID]/+page.server');
const { codeReportHealth } = await import('#lib/server/dashboard/project-health');

const trivy = {
  Results: [
    {
      Vulnerabilities: [
        { VulnerabilityID: 'CVE-1', Severity: 'CRITICAL', PkgName: 'a' },
        { VulnerabilityID: 'CVE-2', Severity: 'LOW', PkgName: 'b' },
      ],
    },
  ],
};
const gitleaks = [{ RuleID: 'aws', File: '.env', Fingerprint: 'f' }];
const day = (n: number) => new Date(Date.UTC(2026, 0, n)).toISOString();

const row = (id: string, tool: string, n: number, result: unknown, extra = {}) => ({
  id,
  serviceId: 's1',
  tool,
  status: 'completed',
  summary: buildStoredSummary(result),
  securityPolicies: null,
  error: null,
  gitInfo: null,
  trigger: 'ci',
  createdAt: day(n),
  updatedAt: day(n),
  ...extra,
});

const event = (params: Record<string, string> = {}) =>
  ({
    parent: async () => ({ project: { id: 'p1', organization: { id: 'o1' } } }),
    locals: { user: { id: 'u1' } },
    params,
  }) as never;

describe('code report loaders and the raw results', () => {
  let results: InstanceType<typeof InMemoryAnalysisResultStore>;

  beforeEach(async () => {
    const db = new InMemoryGitDb();
    results = new InMemoryAnalysisResultStore();
    world.db = db;
    world.results = results;
    world.service = new CodeReportAnalysisService(
      new CodeReportAnalysisRepository(),
      { findById: async () => ({ id: 's1', projectId: 'p1' }) },
      undefined,
      { results },
    );
    db.seed(CodeReportAnalysisEntity.name, [
      row('t-old', 'trivy', 1, trivy),
      row('t-new', 'trivy', 2, trivy),
      row('g-new', 'gitleaks', 3, gitleaks),
      row('failed', 'syft', 4, null, { status: 'failed', summary: null, error: 'boom' }),
    ]);
    // only the latest results are kept, as the retention leaves them
    await results.put('t-new', { serviceId: 's1', tool: 'trivy' }, trivy);
    await results.put('g-new', { serviceId: 's1', tool: 'gitleaks' }, gitleaks);
    results.reads = 0;
    results.writes = 0;
  });

  it('the history list loads summaries and never touches the result store', async () => {
    const data = (await loadHistory(event())) as {
      analyses: { id: string; result: unknown; summary: { totalVulnerabilities: number } | null }[];
    };
    expect(results.reads).toBe(0);
    expect(data.analyses.map((analysis) => analysis.id)).toEqual([
      'failed',
      'g-new',
      't-new',
      't-old',
    ]);
    for (const analysis of data.analyses) expect(analysis.result).toBeNull();
    expect(data.analyses.find((analysis) => analysis.id === 't-new')?.summary).toMatchObject({
      totalVulnerabilities: 2,
      vulnerabilities: { critical: 1, low: 1 },
    });
  });

  it('the project health (dashboards) reads counts from the summaries, not from results', async () => {
    const health = await codeReportHealth('p1');
    expect(results.reads).toBe(0);
    expect(health.totals.critical).toBe(1);
    expect(health.exposedSecrets).toBe(1);
  });

  it('the detail of an analysis reads exactly its own result', async () => {
    const detail = (await loadDetail(event({ analysisID: 't-new' }))) as {
      analysis: { result: unknown; resultExpired: boolean };
    };
    expect(results.reads).toBe(1);
    expect(detail.analysis.result).toEqual(trivy);
    expect(detail.analysis.resultExpired).toBe(false);
  });

  it('the detail of an analysis whose result was dropped keeps the summary and says so', async () => {
    const detail = (await loadDetail(event({ analysisID: 't-old' }))) as {
      analysis: {
        result: unknown;
        resultExpired: boolean;
        summary: { totalVulnerabilities: number };
      };
    };
    expect(detail.analysis.result).toBeNull();
    expect(detail.analysis.resultExpired).toBe(true);
    expect(detail.analysis.summary.totalVulnerabilities).toBe(2);
  });

  it('the detail of a failed analysis has nothing to expire', async () => {
    const detail = (await loadDetail(event({ analysisID: 'failed' }))) as {
      analysis: { resultExpired: boolean };
    };
    expect(detail.analysis.resultExpired).toBe(false);
  });

  it('the service view loads the result of the latest analysis of each tool, in one read', async () => {
    const overview = await (
      world.service as InstanceType<typeof CodeReportAnalysisService>
    ).getServiceOverview('s1');
    expect(results.reads).toBe(1);
    expect(overview.latestByTool.trivy?.id).toBe('t-new');
    expect(overview.latestByTool.trivy?.result).toEqual(trivy);
    expect(overview.latestByTool.gitleaks?.result).toEqual(gitleaks);
    // the history (trends) only has summaries
    expect(overview.analysisHistory.every((entry) => entry.result === null)).toBe(true);
    expect(overview.analysisHistory).toHaveLength(3);
  });
});
