import type {
  AnalysisResultEntry,
  AnalysisResultMeta,
  AnalysisResultStore,
  PutResultOptions,
} from '../../application/analysis-result-store';

/**
 * Fake `AnalysisResultStore` for unit tests: keeps copies like the real one (the result is
 * serialized) and counts the writes the real adapter would make, with the same retention rules.
 */
export class InMemoryAnalysisResultStore implements AnalysisResultStore {
  rows = new Map<
    string,
    { analysisId: string; serviceId: string; tool: string; createdAt: string; json: string }
  >();
  /** table writes made so far (one per `put` / `putMany` / `deleteMany` that changes something) */
  writes = 0;
  /** reads of the table (`get` / `getMany`) */
  reads = 0;
  private clock = 0;

  async put(
    analysisId: string,
    meta: AnalysisResultMeta,
    result: unknown,
    options: PutResultOptions = {},
  ) {
    const key = meta.tool.toLowerCase();
    const same = [...this.rows.values()]
      .filter((row) => row.serviceId === meta.serviceId && row.tool.toLowerCase() === key)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    const row = {
      analysisId,
      serviceId: meta.serviceId,
      tool: meta.tool,
      createdAt: this.now(),
      json: JSON.stringify(result),
    };
    const existing = this.rows.get(analysisId);
    this.writes += 1;
    if (existing) {
      this.rows.set(analysisId, { ...row, createdAt: existing.createdAt });
      return;
    }
    const surplus = options.keep ? Math.max(0, same.length + 1 - options.keep) : 0;
    if (surplus === 0) {
      this.rows.set(analysisId, row);
      return;
    }
    // the new result takes the slot of the oldest one: the same single write
    const [recycled, ...extra] = same.slice(0, surplus);
    this.rows.delete(recycled.analysisId);
    this.rows.set(analysisId, row);
    if (extra.length > 0) {
      this.writes += 1;
      for (const old of extra) this.rows.delete(old.analysisId);
    }
  }

  async putMany(entries: readonly AnalysisResultEntry[]) {
    const fresh = entries.filter((entry) => !this.rows.has(entry.analysisId));
    if (fresh.length === 0) return 0;
    this.writes += 1;
    for (const entry of fresh) {
      this.rows.set(entry.analysisId, {
        analysisId: entry.analysisId,
        serviceId: entry.serviceId,
        tool: entry.tool,
        createdAt: entry.createdAt ?? this.now(),
        json: JSON.stringify(entry.result),
      });
    }
    return fresh.length;
  }

  async get(analysisId: string) {
    return (await this.getMany([analysisId])).get(analysisId) ?? null;
  }

  async getMany(analysisIds: readonly string[]) {
    this.reads += 1;
    const results = new Map<string, unknown>();
    for (const id of analysisIds) {
      const row = this.rows.get(id);
      if (row) results.set(id, JSON.parse(row.json));
    }
    return results;
  }

  async deleteMany(analysisIds: readonly string[]) {
    const present = analysisIds.filter((id) => this.rows.has(id));
    if (present.length === 0) return;
    this.writes += 1;
    for (const id of present) this.rows.delete(id);
  }

  async listIds() {
    return new Set(this.rows.keys());
  }

  // strictly increasing, so the order of the puts is the order of createdAt
  private now() {
    this.clock += 1;
    return new Date(Date.UTC(2026, 0, 1) + this.clock * 1000).toISOString();
  }
}
