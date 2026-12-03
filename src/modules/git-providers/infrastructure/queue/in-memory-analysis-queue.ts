import { randomUUID } from 'node:crypto';
import {
  MAX_JOB_ATTEMPTS,
  RETRY_BACKOFF_MS,
  TRIGGER_PRIORITY,
  ANALYSIS_TRIGGERS,
  type AnalysisJob,
  type AnalysisQueue,
  type AnalysisTrigger,
  type ClaimedAnalysisJob,
  type EnqueueJobInput,
  type EnqueueResult,
  type FailJobInput,
  type FailOutcome,
  type QueueStats,
} from '../../domain/analysis-job';

export type InMemoryAnalysisQueueOptions = {
  /** at most this many `initial_sync` jobs running at once per organization */
  initialSyncConcurrency: number;
  /** most pending jobs; beyond it enqueues are rejected */
  maxPending: number;
  /** epoch milliseconds; injectable for tests */
  now?: () => number;
  /** called with what happened to jobs reaped by a lazy check, so the caller can update analyses */
  onReaped?: (outcomes: FailOutcome[]) => void;
};

type Entry = {
  job: AnalysisJob;
  /** insertion order, the tie-breaker inside one priority */
  seq: number;
  running: boolean;
  workerId?: string;
  leaseMs?: number;
  leaseExpiresAt?: number;
};

const keyOf = (job: Pick<AnalysisJob, 'serviceId' | 'ref'>) => `${job.serviceId}\u0000${job.ref}`;

/**
 * One queue per process (see `getAnalysisQueue`). A restart loses pending jobs, which the ADR
 * accepts. Methods are async only to match the interface; each one runs without awaiting, so two
 * concurrent claims can never get the same job.
 */
export class InMemoryAnalysisQueue implements AnalysisQueue {
  private readonly entries = new Map<string, Entry>();
  private seq = 0;
  private readonly now: () => number;

  constructor(private readonly options: InMemoryAnalysisQueueOptions) {
    this.now = options.now ?? Date.now;
  }

  async enqueue(input: EnqueueJobInput): Promise<EnqueueResult> {
    const pendingSame = this.pendingFor(input);
    if (pendingSame) return this.coalesce(pendingSame, input);

    let evicted: AnalysisJob | undefined;
    if (this.pending().length >= this.options.maxPending) {
      // a manual or push job may take the place of the oldest pending initial sync
      const victim =
        input.trigger === 'initial_sync'
          ? undefined
          : this.pending()
              .filter((entry) => entry.job.trigger === 'initial_sync')
              .sort((a, b) => a.seq - b.seq)[0];
      if (!victim) return { outcome: 'rejected', reason: 'queue_full' };
      this.entries.delete(victim.job.id);
      evicted = victim.job;
    }

    const job: AnalysisJob = {
      ...input,
      tools: [...input.tools],
      analysisIds: { ...input.analysisIds },
      id: randomUUID(),
      attempt: 0,
      enqueuedAt: new Date(this.now()).toISOString(),
    };
    this.entries.set(job.id, { job, seq: this.seq++, running: false });
    return { outcome: 'enqueued', job: clone(job), ...(evicted && { evicted }) };
  }

  async claim(workerId: string, leaseSeconds: number): Promise<ClaimedAnalysisJob | null> {
    this.reap();
    const now = this.now();
    const runningInitial = this.runningInitialByOrganization();
    const runningKeys = new Set(this.running().map((entry) => keyOf(entry.job)));

    const next = this.pending()
      .filter((entry) => {
        if (entry.job.notBefore && Date.parse(entry.job.notBefore) > now) return false;
        // one run per service and branch at a time
        if (runningKeys.has(keyOf(entry.job))) return false;
        if (
          entry.job.trigger === 'initial_sync' &&
          (runningInitial.get(entry.job.organizationId) ?? 0) >= this.options.initialSyncConcurrency
        ) {
          return false;
        }
        return true;
      })
      .sort(
        (a, b) =>
          TRIGGER_PRIORITY[b.job.trigger] - TRIGGER_PRIORITY[a.job.trigger] || a.seq - b.seq,
      )[0];
    if (!next) return null;

    const leaseMs = Math.max(1, leaseSeconds) * 1000;
    next.running = true;
    next.workerId = workerId;
    next.leaseMs = leaseMs;
    next.leaseExpiresAt = now + leaseMs;
    next.job = { ...next.job, attempt: next.job.attempt + 1, notBefore: undefined };
    return this.claimed(next);
  }

  async getOwned(jobId: string, workerId: string) {
    this.reap();
    const entry = this.ownedBy(jobId, workerId);
    return entry ? this.claimed(entry) : null;
  }

  async heartbeat(jobId: string, workerId: string) {
    this.reap();
    const entry = this.ownedBy(jobId, workerId);
    if (!entry) return null;
    entry.leaseExpiresAt = this.now() + (entry.leaseMs ?? 0);
    return { leaseExpiresAt: new Date(entry.leaseExpiresAt).toISOString() };
  }

  async complete(jobId: string, workerId: string) {
    this.reap();
    const entry = this.ownedBy(jobId, workerId);
    if (!entry) return null;
    this.entries.delete(jobId);
    return clone(entry.job);
  }

  async fail(jobId: string, workerId: string, input: FailJobInput) {
    this.reap();
    const entry = this.ownedBy(jobId, workerId);
    if (!entry) return null;
    return this.settleFailure(entry, input);
  }

  async reapExpired(): Promise<FailOutcome[]> {
    return this.reap(false);
  }

  async stats(): Promise<QueueStats> {
    this.reap();
    const zero = () =>
      Object.fromEntries(ANALYSIS_TRIGGERS.map((trigger) => [trigger, 0])) as Record<
        AnalysisTrigger,
        number
      >;
    const pendingByTrigger = zero();
    const runningByTrigger = zero();
    let oldest: number | null = null;
    for (const entry of this.entries.values()) {
      if (entry.running) runningByTrigger[entry.job.trigger] += 1;
      else {
        pendingByTrigger[entry.job.trigger] += 1;
        const enqueued = Date.parse(entry.job.enqueuedAt);
        oldest = oldest === null ? enqueued : Math.min(oldest, enqueued);
      }
    }
    return {
      pending: this.pending().length,
      running: this.running().length,
      pendingByTrigger,
      runningByTrigger,
      oldestPendingSeconds:
        oldest === null ? null : Math.max(0, Math.round((this.now() - oldest) / 1000)),
    };
  }

  // internals

  private coalesce(entry: Entry, input: EnqueueJobInput): EnqueueResult {
    const previous = clone(entry.job);
    const analysisIds: Record<string, string> = {};
    for (const tool of input.tools) {
      analysisIds[tool] = entry.job.analysisIds[tool] ?? input.analysisIds[tool];
    }
    const trigger =
      TRIGGER_PRIORITY[input.trigger] >= TRIGGER_PRIORITY[entry.job.trigger]
        ? input.trigger
        : entry.job.trigger;
    entry.job = {
      ...entry.job,
      ref: input.ref,
      sha: input.sha,
      tools: [...input.tools],
      analysisIds,
      trigger,
      // new work: a pending retry starts over
      attempt: 0,
      notBefore: undefined,
    };
    return { outcome: 'coalesced', job: clone(entry.job), previous };
  }

  private settleFailure(entry: Entry, input: FailJobInput): FailOutcome {
    const { job } = entry;
    this.release(entry);
    const attemptsLeft = job.attempt < MAX_JOB_ATTEMPTS;
    // a newer pending job for the same service and branch already supersedes this one
    if (input.retryable && attemptsLeft && !this.pendingFor(job, entry)) {
      const backoff = RETRY_BACKOFF_MS[Math.min(job.attempt, RETRY_BACKOFF_MS.length) - 1] ?? 0;
      entry.job = { ...job, notBefore: new Date(this.now() + backoff).toISOString() };
      return { outcome: 'retry', job: clone(entry.job) };
    }
    this.entries.delete(job.id);
    const code = input.retryable && attemptsLeft ? 'superseded' : input.code;
    return { outcome: 'failed', job: clone(job), code };
  }

  /** `notify`: report the outcomes to `onReaped` (lazy checks); an explicit sweep returns them instead */
  private reap(notify = true): FailOutcome[] {
    const now = this.now();
    const outcomes: FailOutcome[] = [];
    const expired = this.running()
      .filter((entry) => (entry.leaseExpiresAt ?? 0) <= now)
      .sort((a, b) => a.seq - b.seq);
    for (const entry of expired) {
      outcomes.push(this.settleFailure(entry, { code: 'lease_expired', retryable: true }));
    }
    if (notify && outcomes.length) this.options.onReaped?.(outcomes);
    return outcomes;
  }

  private release(entry: Entry) {
    entry.running = false;
    entry.workerId = undefined;
    entry.leaseMs = undefined;
    entry.leaseExpiresAt = undefined;
  }

  private ownedBy(jobId: string, workerId: string): Entry | null {
    const entry = this.entries.get(jobId);
    return entry?.running && entry.workerId === workerId ? entry : null;
  }

  private pendingFor(job: Pick<AnalysisJob, 'serviceId' | 'ref'>, except?: Entry) {
    const key = keyOf(job);
    return this.pending().find((entry) => entry !== except && keyOf(entry.job) === key);
  }

  private pending() {
    return [...this.entries.values()].filter((entry) => !entry.running);
  }

  private running() {
    return [...this.entries.values()].filter((entry) => entry.running);
  }

  private runningInitialByOrganization() {
    const counts = new Map<string, number>();
    for (const entry of this.running()) {
      if (entry.job.trigger !== 'initial_sync') continue;
      counts.set(entry.job.organizationId, (counts.get(entry.job.organizationId) ?? 0) + 1);
    }
    return counts;
  }

  private claimed(entry: Entry): ClaimedAnalysisJob {
    return {
      ...clone(entry.job),
      workerId: entry.workerId!,
      leaseExpiresAt: new Date(entry.leaseExpiresAt!).toISOString(),
    };
  }
}

function clone(job: AnalysisJob): AnalysisJob {
  return { ...job, tools: [...job.tools], analysisIds: { ...job.analysisIds } };
}
