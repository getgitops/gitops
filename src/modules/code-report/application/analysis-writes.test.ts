import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CodeReportAnalysisEntity, CodeReportAnalysisResultEntity } from '#lib/database/schemas';
import { InMemoryGitDb } from '#lib/server/gitdb/testing';
import type { SecurityPolicy } from '#lib/code-report/security-policy';
import { CodeReportAnalysisRepository } from '../infrastructure/repositories/code-report-analysis.repository';
import { GitDbAnalysisResultStore } from '../infrastructure/analysis-results/gitdb-analysis-result-store';
import { CodeReportAnalysisService } from './code-report-analysis.service';

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('#lib/server/gitdb', () => ({ getGitDb: () => state.db }));

/**
 * Writes per flow, counted on a GitDB that behaves like the real one: every insert, and every
 * update / delete that matches a row, rewrites the WHOLE file of its table.
 *
 * What these flows cost before the raw results moved out of `code_report_analyses` (same code
 * paths, counted by reading the old service): the writes were as many as now minus the result
 * writes, but every one of them rewrote the table that carried the megabytes of raw results
 * (105 MB with 205 rows) and a worker job also wrote the commit once per open row:
 *
 *   CI, 3 tools     in_progress x3: 3 inserts            completed x3: 3 updates      = 6 writes
 *   worker, 3 tools enqueue 1 + claim 1                  results x3: 3 updates
 *                   + commit of the siblings 2 (one per open row)                    = 7 writes
 *
 * (and every authenticated CI request also rewrote api_keys: 7 more writes per CI run).
 */
const ANALYSES = CodeReportAnalysisEntity.name;
const RESULTS = CodeReportAnalysisResultEntity.name;

const SERVICE = { id: 'service-1', projectId: 'project-1', tags: [] };
const trivyResult = {
  Results: [
    {
      Target: 'package-lock.json',
      Vulnerabilities: [
        { VulnerabilityID: 'CVE-1', PkgName: 'a', Severity: 'CRITICAL' },
        { VulnerabilityID: 'CVE-2', PkgName: 'b', Severity: 'HIGH' },
      ],
    },
  ],
};
const syftResult = { artifacts: [{ name: 'a', version: '1', type: 'npm' }] };
const gitleaksResult = [{ RuleID: 'aws-key', File: '.env', Fingerprint: 'f1' }];

describe('writes per flow', () => {
  let db: InMemoryGitDb;
  let service: CodeReportAnalysisService;
  const policies: SecurityPolicy[] = [];

  beforeEach(() => {
    db = new InMemoryGitDb();
    state.db = db;
    service = new CodeReportAnalysisService(
      new CodeReportAnalysisRepository(),
      { findById: async (id) => (id === SERVICE.id ? SERVICE : null) },
      { listByProject: async () => policies },
      { results: new GitDbAnalysisResultStore(async () => db as never), keepResults: 10 },
    );
  });

  /** The writes of one call, by table, and the most any table got in it. */
  async function call<T>(run: () => Promise<T>) {
    db.resetWrites();
    const result = await run();
    const byTable = { analyses: db.writes(ANALYSES), results: db.writes(RESULTS) };
    return { result, ...byTable, total: db.writes() };
  }

  it('CI with 3 tools: one write per table in every HTTP call', async () => {
    const ids: string[] = [];
    const tools = ['trivy', 'syft', 'gitleaks'];
    const results: Record<string, unknown> = {
      trivy: trivyResult,
      syft: syftResult,
      gitleaks: gitleaksResult,
    };

    // status "start" writes nothing; "in_progress" creates the row of the tool
    for (const tool of tools) {
      const started = await call(() =>
        service.startAnalysis({ serviceId: SERVICE.id, tool, trigger: 'ci' }),
      );
      expect(started).toMatchObject({ analyses: 1, results: 0, total: 1 });
      ids.push(started.result.id);
    }

    // "completed": the result goes to the store, status and summary to the row
    let total = 3;
    for (const [index, tool] of tools.entries()) {
      const completed = await call(() =>
        service.completeAnalysis(ids[index], { result: results[tool] }),
      );
      expect(completed).toMatchObject({ analyses: 1, results: 1, total: 2 });
      total += completed.total;
    }

    // 3 inserts + 3 updates + 3 result inserts, and none of them touched the 105 MB table
    expect(total).toBe(9);
    // the analysis rows hold no raw result, only the summary
    for (const row of db.rows(ANALYSES)) {
      expect(row.result ?? null).toBeNull();
      expect(row.summary).toBeTruthy();
    }
    expect(db.rows(RESULTS)).toHaveLength(3);
  });

  it('CI once the retention is full: the new result takes the oldest slot, still one write', async () => {
    for (let run = 0; run < 12; run += 1) {
      const { id } = await service.startAnalysis({
        serviceId: SERVICE.id,
        tool: 'trivy',
        trigger: 'ci',
      });
      const completed = await call(() => service.completeAnalysis(id, { result: trivyResult }));
      expect(completed.results).toBe(1);
      expect(completed.analyses).toBe(1);
    }
    // 12 analyses, the raw result of the latest 10; the others keep their row and summary
    expect(db.rows(RESULTS)).toHaveLength(10);
    expect(db.rows(ANALYSES)).toHaveLength(12);
  });

  it('worker job with 3 tools: no result writes into the analyses table', async () => {
    const items = ['trivy', 'syft', 'gitleaks'].map((tool, index) => ({
      id: `analysis-${index}`,
      serviceId: SERVICE.id,
      tool,
      gitInfo: { branch: 'main', commit: null },
      trigger: 'push',
    }));
    const commit = 'a'.repeat(40);
    const reports: [string, unknown][] = [
      ['analysis-0', trivyResult],
      ['analysis-1', syftResult],
      ['analysis-2', gitleaksResult],
    ];
    const ids = items.map((item) => item.id);

    const enqueue = await call(() => service.createQueued(items));
    expect(enqueue).toMatchObject({ analyses: 1, results: 0, total: 1 });
    const claim = await call(() => service.markInProgress(ids));
    expect(claim).toMatchObject({ analyses: 1, results: 0, total: 1 });

    // what AnalysisWorkerService.saveResult does per tool: saveJobResult, then setCommit of the job
    let total = enqueue.total + claim.total;
    for (const [analysisId, result] of reports) {
      const report = await call(async () => {
        await service.saveJobResult(analysisId, { result, gitInfo: { commit } });
        await service.setCommit(ids, commit);
      });
      expect(report.results).toBe(1);
      total += report.total;
    }

    // the first report also sets the commit of the two siblings (ONE write, it was one per row);
    // the second and third find it already set and write nothing more
    expect(total).toBe(2 + 3 * 2 + 1);
    for (const row of db.rows(ANALYSES)) {
      expect(row.result ?? null).toBeNull();
      expect(row.status).toBe('completed');
      expect((row.gitInfo as { commit: string }).commit).toBe(commit);
    }
  });

  it('setCommit writes nothing when every open row already has the commit', async () => {
    await service.createQueued([
      {
        id: 'a1',
        serviceId: SERVICE.id,
        tool: 'trivy',
        gitInfo: { commit: 'abc1234' },
        trigger: 'push',
      },
    ]);
    const unchanged = await call(() => service.setCommit(['a1'], 'abc1234'));
    expect(unchanged.total).toBe(0);
  });

  it('deleting a service deletes its analyses and results in one write each', async () => {
    const { id } = await service.startAnalysis({ serviceId: SERVICE.id, tool: 'trivy' });
    await service.completeAnalysis(id, { result: trivyResult });
    await service.startAnalysis({ serviceId: SERVICE.id, tool: 'syft' });

    const removed = await call(() => service.deleteAllByService(SERVICE.id));
    expect(removed).toMatchObject({ analyses: 1, results: 1 });
    expect(db.rows(ANALYSES)).toHaveLength(0);
    expect(db.rows(RESULTS)).toHaveLength(0);
  });

  it('revalidating policies only writes the analyses whose compliance changed', async () => {
    const policy: SecurityPolicy = {
      id: 'policy-1',
      projectId: 'project-1',
      slug: 'no-critical',
      name: 'No critical',
      description: null,
      type: 'vulnerabilities',
      enabled: true,
      enforcement: 'block',
      scope: { mode: 'all', services: [], tags: [] },
      rules: {
        maxCritical: 0,
        maxHigh: null,
        maxMedium: null,
        maxLow: null,
        minCvssScore: null,
        ignoreUnfixed: false,
        maxAgeDays: null,
        ignoredCves: [],
      },
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
    };
    policies.splice(0, policies.length, policy);
    const { id } = await service.startAnalysis({ serviceId: SERVICE.id, tool: 'trivy' });
    await service.completeAnalysis(id, { result: trivyResult });

    const services = [{ id: SERVICE.id, tools: ['trivy'] }];
    const same = await call(() => service.revalidateLatestByServices(services));
    expect(same.result.reports).toHaveLength(1);
    expect(same.analyses).toBe(0);

    policies.splice(0, policies.length, {
      ...policy,
      rules: { ...policy.rules, maxCritical: 5 },
    });
    const changed = await call(() => service.revalidateLatestByServices(services));
    expect(changed.analyses).toBe(1);
    expect(changed.result.analysesUpdated).toBe(1);
    // the raw result was read from the store, not from the analysis row
    expect(db.rows(ANALYSES)[0].result ?? null).toBeNull();
  });
});
