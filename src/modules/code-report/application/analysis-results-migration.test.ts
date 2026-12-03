import { beforeEach, describe, expect, it } from 'vitest';
import { CodeReportAnalysisEntity, CodeReportAnalysisResultEntity } from '#lib/database/schemas';
import { buildStoredSummary } from '#lib/code-report/analysis-summary';
import { InMemoryGitDb } from '#lib/server/gitdb/testing';
import { AnalysisMigrationRepository } from '../infrastructure/repositories/analysis-migration.repository';
import { GitDbAnalysisResultStore } from '../infrastructure/analysis-results/gitdb-analysis-result-store';
import { migrateAnalysisResults } from './analysis-results-migration';

const ANALYSES = CodeReportAnalysisEntity.name;
const RESULTS = CodeReportAnalysisResultEntity.name;

const trivy = (high: number) => ({
  Results: [
    { Vulnerabilities: Array.from({ length: high }, () => ({ Severity: 'HIGH', PkgName: 'a' })) },
  ],
});
const gitleaks = [{ RuleID: 'aws', File: '.env', Fingerprint: 'f' }];

const day = (n: number) => new Date(Date.UTC(2026, 0, n)).toISOString();

function row(id: string, serviceId: string, tool: string, n: number, extra = {}) {
  return {
    id,
    serviceId,
    tool,
    status: 'completed',
    result: null,
    summary: null,
    securityPolicies: null,
    error: null,
    gitInfo: { commit: 'abc' },
    trigger: 'ci',
    createdAt: day(n),
    updatedAt: day(n),
    ...extra,
  };
}

describe('migrateAnalysisResults', () => {
  let db: InMemoryGitDb;
  let store: GitDbAnalysisResultStore;
  const run = (keep = 10) =>
    migrateAnalysisResults({
      rows: new AnalysisMigrationRepository(() => db as never),
      results: store,
      keep,
    });

  beforeEach(() => {
    db = new InMemoryGitDb();
    store = new GitDbAnalysisResultStore(async () => db as never);
    db.seed(ANALYSES, [
      // 12 trivy of service 1, 2 gitleaks, one still running, one already migrated, one syft
      ...Array.from({ length: 12 }, (_, i) =>
        row(`t${i}`, 's1', 'trivy', i + 1, { result: trivy(1) }),
      ),
      row('g1', 's1', 'gitleaks', 1, { result: gitleaks }),
      row('g2', 's1', 'gitleaks', 2, { result: [] }),
      row('run', 's1', 'syft', 20, { status: 'in_progress' }),
      row('done', 's2', 'trivy', 3, { summary: buildStoredSummary(trivy(5)) }),
      row('sy', 's2', 'syft', 4, { result: { artifacts: [{ name: 'a', version: '1' }] } }),
    ]);
  });

  it('moves the raw results in one write per table and leaves summaries behind', async () => {
    db.resetWrites();
    const report = await run();

    expect(report).toEqual({ legacyRows: 15, moved: 15 - 2, discarded: 2, backfilled: 0 });
    // ONE write to the result table, whatever the number of rows
    expect(db.writes(RESULTS)).toBe(1);
    // analyses: one write per distinct summary (the first also shrinks the table), never per row
    expect(db.writes(ANALYSES)).toBe(4);

    const rows = db.rows(ANALYSES);
    expect(rows.every((entry) => entry.result === null)).toBe(true);
    expect(rows.find((entry) => entry.id === 't5')?.summary).toMatchObject({
      totalVulnerabilities: 1,
    });
    expect(rows.find((entry) => entry.id === 'g1')?.summary).toMatchObject({ secrets: 1 });
    // updatedAt is the time the analysis completed: the migration does not touch it
    expect(rows.find((entry) => entry.id === 't5')?.updatedAt).toBe(day(6));
    expect(rows.find((entry) => entry.id === 'done')?.summary).toMatchObject({
      totalVulnerabilities: 5,
    });

    // the latest 10 per service and tool are kept (t2..t11); the two oldest are gone for good
    const ids = await store.listIds();
    expect(ids.has('t0')).toBe(false);
    expect(ids.has('t1')).toBe(false);
    expect(ids.has('t2')).toBe(true);
    expect(ids.size).toBe(13);
    expect(await store.get('t11')).toEqual(trivy(1));
    expect(await store.get('g1')).toEqual(gitleaks);
  });

  it('is idempotent: the second run only reads', async () => {
    await run();
    db.resetWrites();
    const again = await run();
    expect(again).toEqual({ legacyRows: 0, moved: 0, discarded: 0, backfilled: 0 });
    expect(db.writes()).toBe(0);
  });

  it('an empty database is a no-op', async () => {
    db.seed(ANALYSES, []);
    expect(await run()).toEqual({ legacyRows: 0, moved: 0, discarded: 0, backfilled: 0 });
    expect(db.writes()).toBe(0);
  });

  it('rebuilds the summary from the store when a run was interrupted halfway', async () => {
    await store.put('lost', { serviceId: 's1', tool: 'trivy' }, trivy(3));
    db.seed(ANALYSES, [row('lost', 's1', 'trivy', 1)]);
    db.resetWrites();
    const report = await run();
    expect(report.backfilled).toBe(1);
    expect(db.rows(ANALYSES)[0].summary).toMatchObject({ totalVulnerabilities: 3 });
    expect(db.writes(RESULTS)).toBe(0);
  });

  it('does not store a result twice when the store already has it', async () => {
    await store.put('t11', { serviceId: 's1', tool: 'trivy' }, trivy(1));
    db.resetWrites();
    const report = await run();
    expect(report.moved).toBe(12);
    expect((await store.listIds()).size).toBe(13);
  });
});
