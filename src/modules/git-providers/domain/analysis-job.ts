import type { GitProviderId } from './git-provider';

/**
 * Analysis jobs and the queue that holds them (ADR 0007, "Queue and workers").
 *
 * Everything here is serializable (strings, numbers, plain objects): the interface must not assume
 * shared memory, so a `RedisAnalysisQueue` can replace `InMemoryAnalysisQueue` later. Jobs carry
 * ids and refs only, never tokens.
 */

export const ANALYSIS_TRIGGERS = ['manual', 'push', 'initial_sync'] as const;
export type AnalysisTrigger = (typeof ANALYSIS_TRIGGERS)[number];

/** Higher first in `claim`. */
export const TRIGGER_PRIORITY: Record<AnalysisTrigger, number> = {
  manual: 3,
  push: 2,
  initial_sync: 1,
};

/** Triggers that mark an analysis as owned by the queue (the CLI / Action ones are `ci`). */
export const QUEUE_TRIGGERS: readonly string[] = ANALYSIS_TRIGGERS;

export const MAX_JOB_ATTEMPTS = 3;
/** Wait before attempt 2 and 3 (index = failed attempts - 1), in milliseconds. */
export const RETRY_BACKOFF_MS = [30_000, 120_000] as const;

export type AnalysisJob = {
  id: string;
  organizationId: string;
  projectId: string;
  serviceId: string;
  connectionId: string;
  repositoryId: string;
  provider: GitProviderId;
  /** branch name, e.g. `main` */
  ref: string;
  /** commit to analyze; `null` = the worker resolves the HEAD of `ref` (manual and initial syncs) */
  sha: string | null;
  tools: string[];
  trigger: AnalysisTrigger;
  /** attempts started so far (0 while it has never been claimed) */
  attempt: number;
  /** tool -> id of its `code_report_analyses` row */
  analysisIds: Record<string, string>;
  /** ISO timestamp */
  enqueuedAt: string;
  /** ISO timestamp: do not hand the job out before this (retry backoff) */
  notBefore?: string;
};

/** A job handed to a worker. */
export type ClaimedAnalysisJob = AnalysisJob & {
  workerId: string;
  /** ISO timestamp */
  leaseExpiresAt: string;
};

export type EnqueueJobInput = Omit<AnalysisJob, 'id' | 'attempt' | 'enqueuedAt' | 'notBefore'>;

export type EnqueueResult =
  | {
      outcome: 'enqueued' | 'coalesced';
      job: AnalysisJob;
      /** the pending job replaced by a coalesced enqueue, as it was before */
      previous?: AnalysisJob;
      /** a pending `initial_sync` dropped to make room */
      evicted?: AnalysisJob;
    }
  | { outcome: 'rejected'; reason: 'queue_full' };

export type FailJobInput = { code: string; retryable: boolean };

/** What happened to a job that failed or whose lease expired. */
export type FailOutcome =
  { outcome: 'retry'; job: AnalysisJob } | { outcome: 'failed'; job: AnalysisJob; code: string };

export type QueueStats = {
  pending: number;
  running: number;
  pendingByTrigger: Record<AnalysisTrigger, number>;
  runningByTrigger: Record<AnalysisTrigger, number>;
  /** age in seconds of the oldest pending job, `null` when none */
  oldestPendingSeconds: number | null;
};

export interface AnalysisQueue {
  enqueue(input: EnqueueJobInput): Promise<EnqueueResult>;
  /** The next eligible job for this worker, or `null`. */
  claim(workerId: string, leaseSeconds: number): Promise<ClaimedAnalysisJob | null>;
  /** The running job if this worker holds its lease, else `null` (nothing changes). */
  getOwned(jobId: string, workerId: string): Promise<ClaimedAnalysisJob | null>;
  /** Extends the lease; `null` when the job is not (any more) this worker's. */
  heartbeat(jobId: string, workerId: string): Promise<{ leaseExpiresAt: string } | null>;
  /** The job, or `null` when it is not this worker's. */
  complete(jobId: string, workerId: string): Promise<AnalysisJob | null>;
  /** `null` when the job is not this worker's. */
  fail(jobId: string, workerId: string, input: FailJobInput): Promise<FailOutcome | null>;
  /** Puts jobs with an expired lease back to pending (or fails them); returns what it did. */
  reapExpired(): Promise<FailOutcome[]>;
  stats(): Promise<QueueStats>;
}
