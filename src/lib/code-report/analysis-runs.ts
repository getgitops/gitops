/**
 * The analyses of a service grouped by run. A queue job creates one analysis per tool in one batch
 * and no job id is stored on the rows, so a run is rebuilt from what the rows share: trigger,
 * branch and commit, created within a short window, one analysis per tool.
 */

export type RunAnalysisRow = {
  id: string;
  tool: string;
  status: string;
  error?: string | null;
  trigger?: string | null;
  gitInfo?: { branch?: string | null; commit?: string | null } | null;
  createdAt: string | Date;
};

export type RunStatus = 'queued' | 'in_progress' | 'completed' | 'failed';

export type AnalysisRun = {
  /** id of its newest analysis (stable key for lists) */
  id: string;
  status: RunStatus;
  /** some tools completed and some failed */
  partial: boolean;
  trigger: string | null;
  branch: string | null;
  commit: string | null;
  tools: string[];
  /** short code of the first failure, if any */
  error: string | null;
  /** ISO date of the newest analysis of the run */
  createdAt: string;
};

/** Analyses of one queue job are created together; CI uploads of one pipeline take a bit longer. */
const QUEUE_WINDOW_MS = 2 * 60_000;
const CI_WINDOW_MS = 10 * 60_000;
const QUEUE_TRIGGERS = new Set(['manual', 'push', 'initial_sync']);

export const DEFAULT_RUNS_LIMIT = 20;
export const MAX_RUNS_LIMIT = 100;

type Group = {
  rows: RunAnalysisRow[];
  trigger: string | null;
  branch: string | null;
  commit: string | null;
  newest: number;
  oldest: number;
};

const timeOf = (row: RunAnalysisRow) => new Date(row.createdAt).getTime();
const same = (a: string | null, b: string | null) => a === b;
const compatible = (a: string | null, b: string | null) => a === null || b === null || a === b;

function summarize(group: Group): AnalysisRun {
  const statuses = group.rows.map((row) => row.status);
  const failed = group.rows.filter((row) => row.status === 'failed');
  const completed = statuses.filter((status) => status === 'completed').length;
  let status: RunStatus;
  if (statuses.includes('in_progress')) status = 'in_progress';
  else if (statuses.includes('queued')) status = 'queued';
  else if (failed.length > 0) status = 'failed';
  else status = 'completed';
  const newest = group.rows.reduce((best, row) => (timeOf(row) > timeOf(best) ? row : best));
  return {
    id: newest.id,
    status,
    partial: status === 'failed' && completed > 0,
    trigger: group.trigger,
    branch: group.branch,
    commit: group.commit,
    tools: [...new Set(group.rows.map((row) => row.tool))].sort(),
    error: failed.find((row) => row.error)?.error ?? null,
    createdAt: new Date(group.newest).toISOString(),
  };
}

/** Newest first; at most `limit` runs. */
export function groupAnalysisRuns(
  rows: readonly RunAnalysisRow[],
  limit = DEFAULT_RUNS_LIMIT,
): AnalysisRun[] {
  const sorted = [...rows].sort((a, b) => timeOf(b) - timeOf(a));
  const groups: Group[] = [];

  for (const row of sorted) {
    const trigger = row.trigger ?? null;
    const branch = row.gitInfo?.branch ?? null;
    const commit = row.gitInfo?.commit ?? null;
    const window = trigger && QUEUE_TRIGGERS.has(trigger) ? QUEUE_WINDOW_MS : CI_WINDOW_MS;
    const at = timeOf(row);
    const group = groups.find(
      (candidate) =>
        same(candidate.trigger, trigger) &&
        same(candidate.branch, branch) &&
        compatible(candidate.commit, commit) &&
        candidate.newest - at <= window &&
        at - candidate.oldest <= window &&
        !candidate.rows.some((existing) => existing.tool === row.tool),
    );
    if (group) {
      group.rows.push(row);
      group.commit ??= commit;
      group.oldest = Math.min(group.oldest, at);
      group.newest = Math.max(group.newest, at);
    } else {
      groups.push({ rows: [row], trigger, branch, commit, newest: at, oldest: at });
    }
  }

  return groups
    .sort((a, b) => b.newest - a.newest)
    .slice(0, Math.max(0, limit))
    .map(summarize);
}

/** Short failure codes the analysis queue and the workers write on `error`. */
export const ANALYSIS_ERROR_CODES = [
  'interrupted',
  'repo_too_large',
  'lease_expired',
  'ref_not_found',
  'job_timeout',
  'no_result',
  'dropped',
  'superseded',
  'repository_unavailable',
  'worker_shutdown',
  'clone_failed',
  'checkout_failed',
  'tool_failed',
  'validation_failed',
  'provider_error',
  'provider_refused',
  'provider_unavailable',
  'rate_limited',
  'network_error',
] as const;

const KNOWN = new Set<string>(ANALYSIS_ERROR_CODES);

/** i18n key of a failure code: `codeReport.runs.errors.<code>`, or `unknown` for anything else. */
export function analysisErrorKey(code: string | null | undefined): string | null {
  if (!code) return null;
  const short = code.trim().toLowerCase();
  return `codeReport.runs.errors.${KNOWN.has(short) ? short : 'unknown'}`;
}

/** i18n key of a trigger (`codeReport.runs.triggers.<trigger>`); null for legacy rows. */
export function analysisTriggerKey(trigger: string | null | undefined): string | null {
  if (!trigger) return null;
  const known = ['push', 'manual', 'initial_sync', 'ci'];
  return `codeReport.runs.triggers.${known.includes(trigger) ? trigger : 'unknown'}`;
}

export function shortCommit(commit: string | null | undefined): string | null {
  return commit ? commit.slice(0, 7) : null;
}
