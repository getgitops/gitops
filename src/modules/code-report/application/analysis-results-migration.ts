import {
  buildStoredSummary,
  readStoredSummary,
  type StoredAnalysisSummary,
} from '#lib/code-report/analysis-summary';
import type { AnalysisResultStore } from './analysis-result-store';

export type LegacyAnalysisRow = {
  id: string;
  serviceId: string;
  tool: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  summary: unknown;
  result: unknown;
};

/** The analysis rows the migration reads and writes (`AnalysisMigrationRepository`). */
export interface AnalysisMigrationRows {
  /** Rows that still carry the raw `result`. */
  listLegacy(): Promise<LegacyAnalysisRow[]>;
  /** Completed rows with neither `result` nor `summary` (a migration interrupted halfway). */
  listCompletedWithoutSummary(): Promise<{ id: string; serviceId: string; tool: string }[]>;
  /** One write: the rows get the summary and lose `result`. */
  replaceResultWithSummary(ids: readonly string[], summary: StoredAnalysisSummary): Promise<void>;
  /** One write: the rows get the summary (they have no `result`). */
  setSummary(ids: readonly string[], summary: StoredAnalysisSummary): Promise<void>;
}

export type MigrationReport = {
  /** rows that had the raw result inside */
  legacyRows: number;
  /** results written to the store */
  moved: number;
  /** results dropped by the retention (older than the latest `keep` of their service and tool) */
  discarded: number;
  /** rows whose summary was rebuilt from the store (a migration interrupted halfway) */
  backfilled: number;
};

type Logger = { info(data: object, message: string): void };

const pairKey = (row: { serviceId: string; tool: string }) =>
  `${row.serviceId}|${row.tool.toLowerCase()}`;

/**
 * Moves the raw results still inside `code_report_analyses` to the result store, once:
 *  1. keeps only the latest `keep` completed results of each service and tool;
 *  2. stores them in ONE write of the result table;
 *  3. in the analysis table, each row gets its summary and loses `result`, in one write per group
 *     of rows sharing the same summary (the first one shrinks the table, the rest are tiny).
 * Idempotent: with nothing left to move it only reads. Safe to interrupt: results are stored first,
 * and a row is never left without result and without summary.
 */
export async function migrateAnalysisResults(deps: {
  rows: AnalysisMigrationRows;
  results: AnalysisResultStore;
  keep: number;
  log?: Logger;
}): Promise<MigrationReport> {
  const { rows, results, keep, log } = deps;
  const report: MigrationReport = { legacyRows: 0, moved: 0, discarded: 0, backfilled: 0 };

  const legacy = await rows.listLegacy();
  report.legacyRows = legacy.length;

  if (legacy.length > 0) {
    const newestFirst = [...legacy]
      .filter((row) => row.status === 'completed')
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    const taken = new Map<string, number>();
    const retained = newestFirst.filter((row) => {
      const key = pairKey(row);
      const count = taken.get(key) ?? 0;
      taken.set(key, count + 1);
      return count < keep;
    });

    report.moved = await results.putMany(
      retained.map((row) => ({
        analysisId: row.id,
        serviceId: row.serviceId,
        tool: row.tool,
        result: row.result,
        createdAt: row.createdAt,
      })),
    );
    report.discarded = legacy.length - retained.length;

    const groups = new Map<string, { summary: StoredAnalysisSummary; ids: string[] }>();
    for (const row of legacy) {
      const summary = readStoredSummary(row.summary) ?? buildStoredSummary(row.result);
      const key = JSON.stringify(summary);
      const group = groups.get(key) ?? { summary, ids: [] };
      group.ids.push(row.id);
      groups.set(key, group);
    }
    for (const group of groups.values()) {
      await rows.replaceResultWithSummary(group.ids, group.summary);
    }
  }

  // an interrupted run can leave completed rows without summary: rebuild it from the store
  const missing = await rows.listCompletedWithoutSummary();
  if (missing.length > 0) {
    const stored = await results.getMany(missing.map((row) => row.id));
    const groups = new Map<string, { summary: StoredAnalysisSummary; ids: string[] }>();
    for (const row of missing) {
      if (!stored.has(row.id)) continue;
      const summary = buildStoredSummary(stored.get(row.id));
      const key = JSON.stringify(summary);
      const group = groups.get(key) ?? { summary, ids: [] };
      group.ids.push(row.id);
      groups.set(key, group);
    }
    for (const group of groups.values()) {
      await rows.setSummary(group.ids, group.summary);
      report.backfilled += group.ids.length;
    }
  }

  if (report.legacyRows > 0 || report.backfilled > 0) {
    log?.info({ ...report }, '[code-report] analysis results migrated to the result store');
  }
  return report;
}
