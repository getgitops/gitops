import { CodeReportAnalysisResultEntity } from '#lib/database/schemas';
import type { CachedGitDb } from '#lib/server/gitdb/cached-client';
import type {
  AnalysisResultEntry,
  AnalysisResultMeta,
  AnalysisResultStore,
  PutResultOptions,
} from '../../application/analysis-result-store';
import { decodeResult, encodeResult } from './result-codec';

function idIn(ids: readonly string[]) {
  const wanted = new Set(ids);
  return {
    kind: 'predicate' as const,
    test: (row: Record<string, unknown>) => wanted.has(String(row.analysisId)),
    debug: `analysisId in [${ids.length}]`,
  };
}

/** now, but always later than `previous`: the retention orders the results by it */
function after(previous: string | undefined): string {
  const now = Date.now();
  const last = previous ? Date.parse(previous) : Number.NEGATIVE_INFINITY;
  return new Date(Number.isFinite(last) && last >= now ? last + 1 : now).toISOString();
}

const toolKey = (tool: string) => tool.toLowerCase();

/**
 * `AnalysisResultStore` over the `code_report_analysis_results` table of a GitDB (the main one or
 * the one of CODE_REPORT_RESULTS_GITDB_*). Every method is at most one GitDB write: GitDB rewrites
 * the whole table file per write, so the number of writes is what costs.
 */
export class GitDbAnalysisResultStore implements AnalysisResultStore {
  constructor(private readonly db: () => Promise<CachedGitDb>) {}

  async put(
    analysisId: string,
    meta: AnalysisResultMeta,
    result: unknown,
    options: PutResultOptions = {},
  ): Promise<void> {
    const encoded = await encodeResult(result);
    const db = await this.db();
    const key = toolKey(meta.tool);
    // projectRows hands the callback the cached snapshot (no copy) and clones only what it returns
    const stored = await db.projectRows(CodeReportAnalysisResultEntity, (rows) =>
      rows
        .filter((row) => row.serviceId === meta.serviceId && toolKey(String(row.tool)) === key)
        .map((row) => ({ id: String(row.analysisId), createdAt: String(row.createdAt) }))
        .sort((left, right) => left.createdAt.localeCompare(right.createdAt)),
    );
    const row = {
      analysisId,
      serviceId: meta.serviceId,
      tool: meta.tool,
      ...encoded,
      createdAt: after(stored.at(-1)?.createdAt),
    };

    if (stored.some((entry) => entry.id === analysisId)) {
      const { analysisId: _id, createdAt: _at, ...replacement } = row;
      void _id;
      void _at;
      await db.update(CodeReportAnalysisResultEntity).set(replacement).where({ analysisId });
      return;
    }

    const surplus = options.keep ? Math.max(0, stored.length + 1 - options.keep) : 0;
    if (surplus === 0) {
      await db.insert(CodeReportAnalysisResultEntity).values(row);
      return;
    }

    // Retention in the SAME write: the new result takes over the row of the oldest one (GitDB has
    // no insert-and-delete in one operation, and every operation rewrites the table file). Only
    // when the table holds more than `keep` (the setting was lowered) is a second write needed.
    const [recycled, ...extra] = stored.slice(0, surplus);
    await db.update(CodeReportAnalysisResultEntity).set(row).where({ analysisId: recycled.id });
    if (extra.length > 0) {
      await db.delete(CodeReportAnalysisResultEntity).where(idIn(extra.map((entry) => entry.id)));
    }
  }

  async putMany(entries: readonly AnalysisResultEntry[]): Promise<number> {
    if (entries.length === 0) return 0;
    const db = await this.db();
    const existing = new Set(await this.listIds());
    const fresh = entries.filter((entry) => !existing.has(entry.analysisId));
    if (fresh.length === 0) return 0;
    const now = new Date().toISOString();
    const rows = [];
    for (const entry of fresh) {
      rows.push({
        analysisId: entry.analysisId,
        serviceId: entry.serviceId,
        tool: entry.tool,
        ...(await encodeResult(entry.result)),
        createdAt: entry.createdAt ?? now,
      });
    }
    await db.insert(CodeReportAnalysisResultEntity).values(rows);
    return rows.length;
  }

  async get(analysisId: string): Promise<unknown | null> {
    return (await this.getMany([analysisId])).get(analysisId) ?? null;
  }

  async getMany(analysisIds: readonly string[]): Promise<Map<string, unknown>> {
    const results = new Map<string, unknown>();
    if (analysisIds.length === 0) return results;
    const wanted = new Set(analysisIds);
    const db = await this.db();
    const rows = await db.projectRows(CodeReportAnalysisResultEntity, (all) =>
      all
        .filter((row) => wanted.has(String(row.analysisId)))
        .map((row) => ({
          id: String(row.analysisId),
          encoding: row.encoding,
          data: row.data,
        })),
    );
    for (const row of rows) results.set(row.id, await decodeResult(row));
    return results;
  }

  async deleteMany(analysisIds: readonly string[]): Promise<void> {
    if (analysisIds.length === 0) return;
    const db = await this.db();
    // GitDB writes nothing when no row matches
    await db.delete(CodeReportAnalysisResultEntity).where(idIn(analysisIds));
  }

  async listIds(): Promise<Set<string>> {
    const db = await this.db();
    return new Set(
      await db.projectRows(CodeReportAnalysisResultEntity, (rows) =>
        rows.map((row) => String(row.analysisId)),
      ),
    );
  }
}
