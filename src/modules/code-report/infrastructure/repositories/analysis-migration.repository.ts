import { CodeReportAnalysisEntity } from '#lib/database/schemas';
import type { StoredAnalysisSummary } from '#lib/code-report/analysis-summary';
import type { CachedGitDb } from '#lib/server/gitdb/cached-client';
import type { AnalysisMigrationRows } from '../../application/analysis-results-migration';

const idIn = (ids: readonly string[]) => {
  const wanted = new Set(ids);
  return {
    kind: 'predicate' as const,
    test: (row: Record<string, unknown>) => wanted.has(String(row.id)),
    debug: `id in [${ids.length}]`,
  };
};

/**
 * The rows the results migration touches (those still carrying the raw `result`). Built on a db
 * provider, not on `getGitDb()`, so the offline script can run it with its own clone.
 */
export class AnalysisMigrationRepository implements AnalysisMigrationRows {
  constructor(private readonly db: () => CachedGitDb) {}

  async listLegacy() {
    return this.db().projectRows(CodeReportAnalysisEntity, (rows) =>
      rows
        .filter((row) => row.result !== null && row.result !== undefined)
        .map((row) => ({
          id: String(row.id),
          serviceId: String(row.serviceId),
          tool: String(row.tool),
          status: String(row.status),
          createdAt: String(row.createdAt),
          updatedAt: String(row.updatedAt ?? row.createdAt),
          summary: row.summary ?? null,
          result: row.result,
        })),
    );
  }

  async listCompletedWithoutSummary() {
    return this.db().projectRows(CodeReportAnalysisEntity, (rows) =>
      rows
        .filter(
          (row) =>
            row.status === 'completed' &&
            (row.result === null || row.result === undefined) &&
            (row.summary === null || row.summary === undefined),
        )
        .map((row) => ({
          id: String(row.id),
          serviceId: String(row.serviceId),
          tool: String(row.tool),
        })),
    );
  }

  /**
   * One write for the rows that share a summary: they get it and lose their raw `result` in the
   * same operation (a crash can never leave a row without both). `updatedAt` is left alone.
   */
  async replaceResultWithSummary(
    ids: readonly string[],
    summary: StoredAnalysisSummary,
  ): Promise<void> {
    if (ids.length === 0) return;
    await this.db()
      .update(CodeReportAnalysisEntity)
      .set({ summary, result: null })
      .where(idIn(ids));
  }

  /** One write for the rows that share the summary (they have no `result`). */
  async setSummary(ids: readonly string[], summary: StoredAnalysisSummary): Promise<void> {
    if (ids.length === 0) return;
    await this.db().update(CodeReportAnalysisEntity).set({ summary }).where(idIn(ids));
  }
}
