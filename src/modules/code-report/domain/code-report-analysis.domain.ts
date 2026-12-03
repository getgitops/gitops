import { Domain } from '#lib/server/domain/domain';
import type { PolicyComplianceReport } from '#lib/code-report/policy-evaluation';
import {
  buildStoredSummary,
  readStoredSummary,
  type StoredAnalysisSummary,
} from '#lib/code-report/analysis-summary';

export type CodeReportAnalysisStatus = 'queued' | 'in_progress' | 'completed' | 'failed';

export interface CodeReportGitInfo {
  repositoryUrl?: string | null;
  branch?: string | null;
  commit?: string | null;
  commitMessage?: string | null;
  author?: string | null;
  committer?: string | null;
  version?: string | null;
  scannedAt?: string | null;
  artifactName?: string | null;
  artifactType?: string | null;
}

// Immutable GitDB snapshots can be keyed: a legacy summary is derived once per snapshot
const derivedSummaries = new WeakMap<object, StoredAnalysisSummary>();

/**
 * The summary of a stored row: the one it carries, or (rows not migrated yet) the one derived
 * from the result still inside it. `null` when it has neither.
 */
export function summaryOfRow(row: { summary?: unknown; result?: unknown }) {
  const stored = readStoredSummary(row.summary);
  if (stored) return stored;
  if (row.result === null || row.result === undefined) return null;
  let derived = derivedSummaries.get(row);
  if (!derived) {
    derived = buildStoredSummary(row.result);
    derivedSummaries.set(row, derived);
  }
  return derived;
}

export class CodeReportAnalysisDomain extends Domain {
  public serviceId: string = '';
  public tool: string = '';
  public status: CodeReportAnalysisStatus = 'in_progress';
  /**
   * LEGACY: the raw result of a row that has not been migrated to the result store yet. New rows
   * never have it; `toJson()` hides it unless asked.
   */
  public legacyResult: unknown = null;
  /** counts of the result; for a legacy row without one it is derived from `legacyResult` */
  public summary: StoredAnalysisSummary | null = null;
  public securityPolicies: PolicyComplianceReport | null = null;
  public error?: string | null = null;
  public gitInfo?: CodeReportGitInfo | null = null;
  /** push | manual | initial_sync (analysis queue) or ci (CLI / Action); null on legacy rows */
  public trigger?: string | null = null;

  constructor(data: any) {
    super(data);
    this.serviceId = data.serviceId;
    this.tool = data.tool;
    this.status = data.status;
    this.legacyResult = data.result ?? null;
    this.summary = summaryOfRow(data);
    this.securityPolicies = data.securityPolicies ?? null;
    this.error = data.error ?? null;
    this.gitInfo = data.gitInfo ?? null;
    this.trigger = data.trigger ?? null;
  }

  /**
   * Lists and dashboards never carry the raw result: `result` is `null` unless the caller attaches
   * it from the result store (or asks for the legacy one of a not yet migrated row).
   */
  toJson(options: { withLegacyResult?: boolean } = {}) {
    return {
      id: this.id,
      serviceId: this.serviceId,
      tool: this.tool,
      status: this.status,
      result: options.withLegacyResult ? this.legacyResult : (null as unknown),
      summary: this.summary,
      securityPolicies: this.securityPolicies,
      error: this.error,
      gitInfo: this.gitInfo,
      trigger: this.trigger,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
    };
  }
}
