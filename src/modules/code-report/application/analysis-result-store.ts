/**
 * Where the raw output of the scanners (Trivy, Syft, Gitleaks: megabytes of JSON) lives. The
 * analysis rows only keep the summary; anything that needs the findings asks this port, and only
 * for the analyses it shows. Today the adapter is a GitDB table; an object store (S3 / GCS) can
 * replace it without touching the application layer.
 */
export type AnalysisResultMeta = {
  serviceId: string;
  tool: string;
};

export type AnalysisResultEntry = AnalysisResultMeta & {
  analysisId: string;
  result: unknown;
  /** when the analysis completed; the retention orders by it (default: now) */
  createdAt?: string;
};

export type PutResultOptions = {
  /**
   * Results kept per service and tool, this one included: the oldest beyond it are dropped in the
   * same write that stores the new one. Without it nothing is dropped.
   */
  keep?: number;
};

export interface AnalysisResultStore {
  /** Stores (or replaces) the result of an analysis and applies the retention, one write. */
  put(
    analysisId: string,
    meta: AnalysisResultMeta,
    result: unknown,
    options?: PutResultOptions,
  ): Promise<void>;
  /** Many results at once (migration), in one write; ids already stored are skipped. */
  putMany(entries: readonly AnalysisResultEntry[]): Promise<number>;
  /** `null` when the analysis has no stored result (never had one, or the retention dropped it). */
  get(analysisId: string): Promise<unknown | null>;
  /** One read for all the ids; ids without a stored result are absent from the map. */
  getMany(analysisIds: readonly string[]): Promise<Map<string, unknown>>;
  /** Deletes the results of the given analyses (one write, none when there is nothing to delete). */
  deleteMany(analysisIds: readonly string[]): Promise<void>;
  /** Ids of every analysis with a stored result. */
  listIds(): Promise<Set<string>>;
}
