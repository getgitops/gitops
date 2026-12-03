import { randomUUID } from 'node:crypto';
import { createLogger } from '#lib/server/logger';
import { publishAfterWrite } from '#lib/server/events';
import type {
  AnalysisJob,
  AnalysisQueue,
  AnalysisTrigger,
  ClaimedAnalysisJob,
  FailJobInput,
  FailOutcome,
  QueueStats,
} from '../domain/analysis-job';
import type { GitProviderId } from '../domain/git-provider';
import type { GitRepositoryRepositoryPort } from '../infrastructure/repositories/git-repository.repository';
import type { AnalysisRecordsGateway } from './ports';
import type { GitProviderEventPublisher } from './provider-events';

const log = createLogger('analysis-jobs');

/** What a trigger asks for; the queue adds ids, attempts and timestamps. */
export type AnalysisRequest = {
  organizationId: string;
  projectId: string;
  serviceId: string;
  connectionId: string;
  repositoryId: string;
  provider: GitProviderId;
  /** branch name */
  branch: string;
  /** `null`: the worker resolves the HEAD of the branch */
  sha: string | null;
  tools: string[];
  trigger: AnalysisTrigger;
};

export type EnqueueOutcome =
  | { queued: true; jobId: string; coalesced: boolean }
  | { queued: false; reason: 'disabled' | 'queue_full' | 'no_tools' | 'failed' };

/**
 * Orchestrates the queue and the analyses it owns: creates one `queued` row per tool when a job is
 * enqueued, and moves them with the job (claim -> in_progress, retry -> queued, final failure ->
 * failed). Completion with results belongs to the internal worker API (#159), which stores each
 * tool's result with `CodeReportAnalysisService.saveJobResult` and then calls `complete`.
 *
 * Every mutation runs one at a time, so a claim never sees a job whose rows are not written yet.
 */
export class AnalysisJobService {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly queue: AnalysisQueue,
    private readonly records: AnalysisRecordsGateway,
    private readonly repositories: Pick<GitRepositoryRepositoryPort, 'findById'>,
    private readonly enabled: () => boolean,
    /** `code_report.analysis.queued`, once per job after its rows are written */
    private readonly events?: GitProviderEventPublisher,
  ) {}

  isEnabled(): boolean {
    return this.enabled();
  }

  enqueue(request: AnalysisRequest): Promise<EnqueueOutcome> {
    return this.exclusive(async () => {
      const context = {
        serviceId: request.serviceId,
        branch: request.branch,
        trigger: request.trigger,
      };
      if (!this.enabled()) {
        log.debug(context, '[analysis-jobs] workers disabled, nothing queued');
        return { queued: false, reason: 'disabled' };
      }
      const tools = [...new Set(request.tools)];
      if (tools.length === 0) {
        log.debug(context, '[analysis-jobs] no tools to run, nothing queued');
        return { queued: false, reason: 'no_tools' };
      }

      const repository = await this.repositories.findById(request.repositoryId).catch(() => null);
      const gitInfo = {
        branch: request.branch,
        commit: request.sha,
        ...(repository?.htmlUrl && { repositoryUrl: repository.htmlUrl }),
      };
      const fresh = Object.fromEntries(tools.map((tool) => [tool, randomUUID()]));

      try {
        const result = await this.queue.enqueue({
          organizationId: request.organizationId,
          projectId: request.projectId,
          serviceId: request.serviceId,
          connectionId: request.connectionId,
          repositoryId: request.repositoryId,
          provider: request.provider,
          ref: request.branch,
          sha: request.sha,
          tools,
          trigger: request.trigger,
          analysisIds: fresh,
        });

        if (result.outcome === 'rejected') {
          log.warn(
            { ...context, reason: result.reason },
            '[analysis-jobs] queue full, job rejected',
          );
          return { queued: false, reason: 'queue_full' };
        }
        if (result.evicted) {
          log.warn(
            { jobId: result.evicted.id, serviceId: result.evicted.serviceId },
            '[analysis-jobs] queue full, dropped the oldest pending initial sync',
          );
          await this.records.failMany(Object.values(result.evicted.analysisIds), 'dropped');
        }

        const { job, previous } = result;
        const toCreate = Object.entries(job.analysisIds).filter(
          ([tool, id]) => previous?.analysisIds[tool] !== id,
        );
        const reused = Object.entries(job.analysisIds)
          .filter(([tool, id]) => previous?.analysisIds[tool] === id)
          .map(([, id]) => id);
        const removed = previous
          ? Object.entries(previous.analysisIds)
              .filter(([tool]) => !(tool in job.analysisIds))
              .map(([, id]) => id)
          : [];

        await this.records.createQueued(
          toCreate.map(([tool, id]) => ({
            id,
            serviceId: job.serviceId,
            tool,
            gitInfo,
            trigger: job.trigger,
          })),
        );
        if (reused.length) await this.records.markQueued(reused, { gitInfo, trigger: job.trigger });
        if (removed.length) await this.records.deleteMany(removed);

        log.info(
          { ...context, jobId: job.id, coalesced: result.outcome === 'coalesced' },
          '[analysis-jobs] job queued',
        );
        await publishAfterWrite(
          this.events,
          log,
          'code_report.analysis.queued',
          {
            jobId: job.id,
            serviceId: job.serviceId,
            repositoryId: job.repositoryId,
            tools: job.tools,
            analysisIds: Object.values(job.analysisIds),
            trigger: job.trigger,
            gitInfo: {
              repositoryUrl: gitInfo.repositoryUrl ?? null,
              branch: gitInfo.branch,
              commit: gitInfo.commit,
              version: null,
            },
            coalesced: result.outcome === 'coalesced',
          },
          { organizationId: job.organizationId, projectId: job.projectId },
        );
        return { queued: true, jobId: job.id, coalesced: result.outcome === 'coalesced' };
      } catch (error) {
        log.error({ err: error, ...context }, '[analysis-jobs] enqueue failed');
        return { queued: false, reason: 'failed' };
      }
    });
  }

  /** Hands the next job to a worker and marks its analyses `in_progress`. */
  claim(workerId: string, leaseSeconds: number): Promise<ClaimedAnalysisJob | null> {
    return this.exclusive(async () => {
      if (!this.enabled()) return null;
      const job = await this.queue.claim(workerId, leaseSeconds);
      if (job) await this.records.markInProgress(Object.values(job.analysisIds));
      return job;
    });
  }

  /** The running job when `workerId` holds its lease. */
  owned(jobId: string, workerId: string) {
    return this.queue.getOwned(jobId, workerId);
  }

  heartbeat(jobId: string, workerId: string) {
    return this.queue.heartbeat(jobId, workerId);
  }

  /**
   * The worker is done and has stored every tool's result. Analyses of the job that are still open
   * had no result: they fail with `no_result`.
   */
  complete(jobId: string, workerId: string): Promise<AnalysisJob | null> {
    return this.exclusive(async () => {
      const job = await this.queue.complete(jobId, workerId);
      if (job) await this.records.failMany(Object.values(job.analysisIds), 'no_result');
      return job;
    });
  }

  fail(jobId: string, workerId: string, input: FailJobInput): Promise<FailOutcome | null> {
    return this.exclusive(async () => {
      const outcome = await this.queue.fail(jobId, workerId, input);
      if (outcome) await this.applyOutcomes([outcome]);
      return outcome;
    });
  }

  /** Periodic and lazy check of expired leases; the analyses follow the jobs. */
  reapExpired(): Promise<FailOutcome[]> {
    return this.exclusive(async () => {
      const outcomes = await this.queue.reapExpired();
      await this.applyOutcomes(outcomes);
      return outcomes;
    });
  }

  /**
   * Outcomes the queue produced by itself (a lazy lease check inside `claim` / `stats`). Fire and
   * forget: errors are logged.
   */
  handleReaped(outcomes: FailOutcome[]): void {
    void this.exclusive(() => this.applyOutcomes(outcomes)).catch((error) =>
      log.error({ err: error }, '[analysis-jobs] updating analyses of expired jobs failed'),
    );
  }

  async stats(): Promise<QueueStats & { enabled: boolean }> {
    return { ...(await this.queue.stats()), enabled: this.enabled() };
  }

  /** Startup (once per process): analyses the queue owned that a restart left open are `interrupted`. */
  async recoverInterrupted(): Promise<number> {
    const count = await this.records.failInterrupted();
    if (count > 0) log.warn({ count }, '[analysis-jobs] marked interrupted analyses as failed');
    return count;
  }

  private async applyOutcomes(outcomes: FailOutcome[]) {
    for (const outcome of outcomes) {
      const ids = Object.values(outcome.job.analysisIds);
      if (outcome.outcome === 'retry') {
        log.info(
          { jobId: outcome.job.id, attempt: outcome.job.attempt },
          '[analysis-jobs] job will retry',
        );
        await this.records.markQueued(ids);
      } else {
        log.warn({ jobId: outcome.job.id, code: outcome.code }, '[analysis-jobs] job failed');
        await this.records.failMany(ids, outcome.code);
      }
    }
  }

  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.chain.then(task, task);
    this.chain = run.catch(() => undefined);
    return run;
  }
}
