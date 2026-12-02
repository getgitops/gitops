import { createLogger } from '#lib/server/logger';
import { GitProviderError, type GitProvider, type GitProviderId } from '../domain/git-provider';
import type { ClaimedAnalysisJob } from '../domain/analysis-job';
import type { GitConnectionRepositoryPort } from '../infrastructure/repositories/git-connection.repository';
import type { GitRepositoryRepositoryPort } from '../infrastructure/repositories/git-repository.repository';
import type { AnalysisJobService } from './analysis-jobs.service';
import type { AnalysisRecordsGateway } from './ports';

const log = createLogger('analysis-worker');

export const DEFAULT_LEASE_SECONDS = 120;
export const MIN_LEASE_SECONDS = 30;
export const MAX_LEASE_SECONDS = 600;
export const MAX_ERROR_LENGTH = 200;
export const FAIL_CODE_PATTERN = /^[a-z_]{1,40}$/;
const COMMIT_PATTERN = /^[0-9a-f]{7,64}$/i;
const TRANSIENT_PROVIDER_CODES = new Set(['rate_limited', 'provider_error', 'network_error']);

/** What a worker sees of a job: nothing internal (no organization, project, service or connection ids). */
export type WorkerJob = {
  id: string;
  provider: GitProviderId;
  ref: string;
  sha: string | null;
  tools: string[];
  trigger: string;
  attempt: number;
  analysisIds: Record<string, string>;
  repository: { fullName: string; cloneUrl: string; defaultBranch: string };
};

export type WorkerClaim = { job: WorkerJob; leaseSeconds: number; heartbeatSeconds: number };

export type WorkerFailure =
  | 'lease_lost'
  | 'unknown_tool'
  | 'invalid_request'
  | 'already_reported'
  | 'repository_unavailable'
  | 'provider_unavailable'
  | 'provider_refused';

export type WorkerResult<T> =
  { ok: true; value: T } | { ok: false; error: WorkerFailure; detail?: string };

const ok = <T>(value: T): WorkerResult<T> => ({ ok: true, value });
const fail = (error: WorkerFailure, detail?: string): WorkerResult<never> => ({
  ok: false,
  error,
  detail,
});

/** Short, single-line, bounded text safe to store as an analysis error. */
export function sanitizeError(value: unknown): string {
  const text = String(value ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (text || 'tool_failed').slice(0, MAX_ERROR_LENGTH);
}

/** The logic behind `/api/internal/analysis-jobs/**` (docs/analysis-workers.md). Auth happens in the hook. */
export class AnalysisWorkerService {
  constructor(
    private readonly jobs: AnalysisJobService,
    private readonly records: AnalysisRecordsGateway,
    private readonly repositories: Pick<GitRepositoryRepositoryPort, 'findById'>,
    private readonly connections: Pick<GitConnectionRepositoryPort, 'findById'>,
    private readonly providers: (id: GitProviderId) => GitProvider | null,
    /** base web URL of the provider, e.g. `https://github.com` */
    private readonly webUrl: (provider: GitProviderId) => string,
  ) {}

  /** `null`: nothing to do (no work, or workers disabled). */
  async claim(workerId: string, requestedLease?: number): Promise<WorkerClaim | null> {
    const leaseSeconds = clampLease(requestedLease);
    const job = await this.jobs.claim(workerId, leaseSeconds);
    if (!job) return null;
    const repository = await this.repositories.findById(job.repositoryId);
    if (!repository || repository.status === 'disconnected' || repository.archived) {
      log.warn(
        { jobId: job.id, workerId },
        '[analysis-worker] repository unavailable, failing the job',
      );
      await this.jobs.fail(job.id, workerId, { code: 'repository_unavailable', retryable: false });
      return null;
    }
    log.info(
      { audit: true, action: 'claim', workerId, jobId: job.id, trigger: job.trigger },
      '[analysis-worker] job claimed',
    );
    return {
      job: {
        id: job.id,
        provider: job.provider,
        ref: job.ref,
        sha: job.sha,
        tools: job.tools,
        trigger: job.trigger,
        attempt: job.attempt,
        analysisIds: job.analysisIds,
        repository: {
          fullName: repository.fullName,
          cloneUrl: `${this.webUrl(job.provider).replace(/\/+$/, '')}/${repository.fullName}.git`,
          defaultBranch: repository.defaultBranch,
        },
      },
      leaseSeconds,
      heartbeatSeconds: Math.max(5, Math.floor(leaseSeconds / 3)),
    };
  }

  async heartbeat(
    jobId: string,
    workerId: string,
  ): Promise<WorkerResult<{ leaseExpiresAt: string }>> {
    const beat = await this.jobs.heartbeat(jobId, workerId);
    return beat ? ok(beat) : fail('lease_lost');
  }

  /** A short-lived installation token limited to the job's repository (read-only contents). */
  async issueToken(
    jobId: string,
    workerId: string,
  ): Promise<WorkerResult<{ token: string; expiresAt: string }>> {
    const job = await this.jobs.owned(jobId, workerId);
    if (!job) return fail('lease_lost');
    const [repository, connection] = await Promise.all([
      this.repositories.findById(job.repositoryId),
      this.connections.findById(job.connectionId),
    ]);
    const provider = this.providers(job.provider);
    if (!repository || !connection || connection.status !== 'active' || !provider) {
      return fail('repository_unavailable');
    }
    try {
      const credentials = await provider.cloneCredentials(
        connection.externalId,
        repository.externalId,
      );
      log.info(
        { audit: true, action: 'token', workerId, jobId },
        '[analysis-worker] clone token issued',
      );
      return ok({ token: credentials.password, expiresAt: credentials.expiresAt });
    } catch (error) {
      const code = error instanceof GitProviderError ? error.code : 'provider_error';
      log.warn({ workerId, jobId, code }, '[analysis-worker] clone token failed');
      return fail(
        TRANSIENT_PROVIDER_CODES.has(code) ? 'provider_unavailable' : 'provider_refused',
        code,
      );
    }
  }

  async saveResult(
    jobId: string,
    workerId: string,
    input: {
      tool?: unknown;
      status?: unknown;
      result?: unknown;
      error?: unknown;
      commit?: unknown;
    },
  ): Promise<WorkerResult<{ analysisId: string }>> {
    const job = await this.jobs.owned(jobId, workerId);
    if (!job) return fail('lease_lost');
    const tool = typeof input.tool === 'string' ? input.tool : '';
    const analysisId = Object.hasOwn(job.analysisIds, tool) ? job.analysisIds[tool] : undefined;
    if (!analysisId) return fail('unknown_tool');
    if (input.status !== 'completed' && input.status !== 'failed')
      return fail('invalid_request', 'status');
    const commit =
      typeof input.commit === 'string' && COMMIT_PATTERN.test(input.commit)
        ? input.commit
        : undefined;
    if (input.commit !== undefined && input.commit !== null && !commit)
      return fail('invalid_request', 'commit');

    if (input.status === 'completed') {
      if (input.result === undefined || input.result === null)
        return fail('invalid_request', 'result');
      try {
        await this.records.saveResult(analysisId, { result: input.result, commit });
      } catch (error) {
        if (error instanceof Error && /not open|does not belong/.test(error.message)) {
          return fail('already_reported');
        }
        throw error;
      }
    } else {
      await this.records.failMany([analysisId], sanitizeError(input.error));
    }
    if (commit) await this.setCommit(job, commit);
    return ok({ analysisId });
  }

  /** The worker reported every tool: closes the job (tools without a result fail with `no_result`). */
  async complete(jobId: string, workerId: string): Promise<WorkerResult<{ status: 'completed' }>> {
    const job = await this.jobs.complete(jobId, workerId);
    if (!job) return fail('lease_lost');
    log.info(
      { audit: true, action: 'complete', workerId, jobId },
      '[analysis-worker] job completed',
    );
    return ok({ status: 'completed' });
  }

  async fail(
    jobId: string,
    workerId: string,
    input: { code?: unknown; retryable?: unknown },
  ): Promise<WorkerResult<{ outcome: 'retry' | 'failed'; attempt: number; notBefore?: string }>> {
    if (
      typeof input.code !== 'string' ||
      !FAIL_CODE_PATTERN.test(input.code) ||
      typeof input.retryable !== 'boolean'
    ) {
      return fail('invalid_request');
    }
    const outcome = await this.jobs.fail(jobId, workerId, {
      code: input.code,
      retryable: input.retryable,
    });
    if (!outcome) return fail('lease_lost');
    log.info(
      { audit: true, action: 'fail', workerId, jobId, code: input.code, outcome: outcome.outcome },
      '[analysis-worker] job failed',
    );
    return ok({
      outcome: outcome.outcome,
      attempt: outcome.job.attempt,
      ...(outcome.outcome === 'retry' &&
        outcome.job.notBefore && { notBefore: outcome.job.notBefore }),
    });
  }

  private async setCommit(job: ClaimedAnalysisJob, commit: string) {
    await this.records.setCommit(Object.values(job.analysisIds), commit);
  }
}

function clampLease(value: unknown): number {
  const seconds =
    typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : DEFAULT_LEASE_SECONDS;
  return Math.min(MAX_LEASE_SECONDS, Math.max(MIN_LEASE_SECONDS, seconds));
}
