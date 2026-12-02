import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GitProviderError, type GitProvider } from '../domain/git-provider';
import { InMemoryAnalysisQueue } from '../infrastructure/queue/in-memory-analysis-queue';
import {
  InMemoryGitConnectionRepository,
  InMemoryGitRepositoryRepository,
} from '../infrastructure/repositories/in-memory.repositories';
import { AnalysisJobService, type AnalysisRequest } from './analysis-jobs.service';
import { AnalysisWorkerService, sanitizeError } from './analysis-worker.service';
import type { AnalysisRecordsGateway } from './ports';

type Row = {
  id: string;
  tool: string;
  status: string;
  error: string | null;
  gitInfo: Record<string, unknown>;
  result?: unknown;
};

class FakeRecords implements AnalysisRecordsGateway {
  rows = new Map<string, Row>();
  async createQueued(items: Parameters<AnalysisRecordsGateway['createQueued']>[0]) {
    for (const item of items) this.rows.set(item.id, { ...item, status: 'queued', error: null });
  }
  async markQueued(ids: string[]) {
    for (const id of ids) Object.assign(this.rows.get(id)!, { status: 'queued' });
  }
  async markInProgress(ids: string[]) {
    for (const id of ids) Object.assign(this.rows.get(id)!, { status: 'in_progress' });
  }
  async failMany(ids: string[], error: string) {
    for (const id of ids) {
      const row = this.rows.get(id)!;
      if (row.status === 'queued' || row.status === 'in_progress')
        Object.assign(row, { status: 'failed', error });
    }
  }
  async deleteMany() {}
  async saveResult(id: string, input: { result: unknown; commit?: string }) {
    const row = this.rows.get(id)!;
    if (row.status !== 'in_progress') throw new Error('Analysis is not open');
    Object.assign(row, { status: 'completed', result: input.result });
  }
  async setCommit(ids: string[], commit: string) {
    for (const id of ids) this.rows.get(id)!.gitInfo.commit = commit;
  }
  async failInterrupted() {
    return 0;
  }
}

const request = (extra: Partial<AnalysisRequest> = {}): AnalysisRequest => ({
  organizationId: 'org-1',
  projectId: 'project-1',
  serviceId: 'svc-1',
  connectionId: 'conn-1',
  repositoryId: 'repo-1',
  provider: 'github',
  branch: 'main',
  sha: null,
  tools: ['trivy', 'gitleaks'],
  trigger: 'push',
  ...extra,
});

let clock = 0;
let enabled = true;
const cloneCredentials = vi.fn();

function fixture() {
  const records = new FakeRecords();
  const repositories = new InMemoryGitRepositoryRepository();
  repositories.rows.push({
    id: 'repo-1',
    externalId: 'ext-1',
    fullName: 'acme/api',
    defaultBranch: 'main',
    htmlUrl: 'https://github.test/acme/api',
    status: 'assigned',
    archived: false,
  } as never);
  const connections = new InMemoryGitConnectionRepository();
  connections.rows.push({ id: 'conn-1', externalId: '1001', status: 'active' } as never);
  const queue = new InMemoryAnalysisQueue({
    initialSyncConcurrency: 2,
    maxPending: 100,
    now: () => clock,
  });
  const jobs = new AnalysisJobService(queue, records, repositories, () => enabled);
  const provider = { cloneCredentials } as unknown as GitProvider;
  const worker = new AnalysisWorkerService(
    jobs,
    records,
    repositories,
    connections,
    () => provider,
    () => 'https://github.com',
  );
  return { records, jobs, worker };
}

beforeEach(() => {
  clock = Date.parse('2026-01-01T00:00:00Z');
  enabled = true;
  cloneCredentials.mockReset();
});

describe('AnalysisWorkerService', () => {
  it('claim exposes only what the worker needs', async () => {
    const fx = fixture();
    await fx.jobs.enqueue(request());
    const claim = await fx.worker.claim('w1');
    expect(claim).toMatchObject({
      leaseSeconds: 120,
      heartbeatSeconds: 40,
      job: {
        provider: 'github',
        ref: 'main',
        sha: null,
        tools: ['trivy', 'gitleaks'],
        trigger: 'push',
        attempt: 1,
        repository: {
          fullName: 'acme/api',
          cloneUrl: 'https://github.com/acme/api.git',
          defaultBranch: 'main',
        },
      },
    });
    expect(Object.keys(claim!.job).sort()).toEqual([
      'analysisIds',
      'attempt',
      'id',
      'provider',
      'ref',
      'repository',
      'sha',
      'tools',
      'trigger',
    ]);
    expect(JSON.stringify(claim)).not.toMatch(/org-1|conn-1|project-1|svc-1/);
    expect(await fx.worker.claim('w1')).toBeNull();
  });

  it('clamps the lease and returns nothing when workers are disabled', async () => {
    const fx = fixture();
    await fx.jobs.enqueue(request());
    enabled = false;
    expect(await fx.worker.claim('w1')).toBeNull();
    enabled = true;
    // enqueued while enabled, claimed with a clamped lease
    expect((await fx.worker.claim('w1', 5))?.leaseSeconds).toBe(30);
  });

  it('two concurrent claims never get the same job', async () => {
    const fx = fixture();
    await fx.jobs.enqueue(request());
    const results = await Promise.all([
      fx.worker.claim('w1'),
      fx.worker.claim('w2'),
      fx.worker.claim('w3'),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('fails a job whose repository is gone', async () => {
    const fx = fixture();
    await fx.jobs.enqueue(request({ repositoryId: 'missing' }));
    expect(await fx.worker.claim('w1')).toBeNull();
    expect([...fx.records.rows.values()].map((row) => row.error)).toEqual([
      'repository_unavailable',
      'repository_unavailable',
    ]);
  });

  it('heartbeat answers lease_lost to anyone but the owner', async () => {
    const fx = fixture();
    await fx.jobs.enqueue(request());
    const { job } = (await fx.worker.claim('w1'))!;
    expect(await fx.worker.heartbeat(job.id, 'w2')).toEqual({ ok: false, error: 'lease_lost' });
    expect((await fx.worker.heartbeat(job.id, 'w1')).ok).toBe(true);
    clock += 121_000;
    expect(await fx.worker.heartbeat(job.id, 'w1')).toEqual({ ok: false, error: 'lease_lost' });
  });

  it('issues clone tokens only to the owner and maps provider errors', async () => {
    const fx = fixture();
    await fx.jobs.enqueue(request());
    const { job } = (await fx.worker.claim('w1'))!;
    cloneCredentials.mockResolvedValue({
      username: 'x-access-token',
      password: 'tok',
      expiresAt: '2026-01-01T01:00:00Z',
      cloneUrl: '',
    });

    expect(await fx.worker.issueToken(job.id, 'w2')).toEqual({ ok: false, error: 'lease_lost' });
    expect(cloneCredentials).not.toHaveBeenCalled();
    expect(await fx.worker.issueToken(job.id, 'w1')).toEqual({
      ok: true,
      value: { token: 'tok', expiresAt: '2026-01-01T01:00:00Z' },
    });
    expect(cloneCredentials).toHaveBeenCalledWith('1001', 'ext-1');

    cloneCredentials.mockRejectedValue(new GitProviderError('network_error'));
    expect(await fx.worker.issueToken(job.id, 'w1')).toMatchObject({
      ok: false,
      error: 'provider_unavailable',
      detail: 'network_error',
    });
    cloneCredentials.mockRejectedValue(new GitProviderError('installation_not_found'));
    expect(await fx.worker.issueToken(job.id, 'w1')).toMatchObject({
      ok: false,
      error: 'provider_refused',
    });
  });

  it('stores results per tool, rejects foreign tools and records the resolved commit', async () => {
    const fx = fixture();
    await fx.jobs.enqueue(request());
    const { job } = (await fx.worker.claim('w1'))!;

    expect(
      await fx.worker.saveResult(job.id, 'w1', { tool: 'syft', status: 'completed', result: {} }),
    ).toEqual({
      ok: false,
      error: 'unknown_tool',
    });
    expect(
      await fx.worker.saveResult(job.id, 'w2', { tool: 'trivy', status: 'completed', result: {} }),
    ).toEqual({
      ok: false,
      error: 'lease_lost',
    });
    expect(
      await fx.worker.saveResult(job.id, 'w1', { tool: 'trivy', status: 'completed' }),
    ).toMatchObject({
      ok: false,
      error: 'invalid_request',
    });
    expect(
      await fx.worker.saveResult(job.id, 'w1', {
        tool: 'trivy',
        status: 'completed',
        result: {},
        commit: 'not a sha',
      }),
    ).toMatchObject({
      ok: false,
      error: 'invalid_request',
    });

    const commit = 'c'.repeat(40);
    expect(
      (
        await fx.worker.saveResult(job.id, 'w1', {
          tool: 'trivy',
          status: 'completed',
          result: { a: 1 },
          commit,
        })
      ).ok,
    ).toBe(true);
    expect(fx.records.rows.get(job.analysisIds.trivy)).toMatchObject({
      status: 'completed',
      result: { a: 1 },
    });
    expect(fx.records.rows.get(job.analysisIds.gitleaks)!.gitInfo.commit).toBe(commit);

    expect(
      await fx.worker.saveResult(job.id, 'w1', { tool: 'trivy', status: 'completed', result: {} }),
    ).toEqual({
      ok: false,
      error: 'already_reported',
    });

    await fx.worker.saveResult(job.id, 'w1', {
      tool: 'gitleaks',
      status: 'failed',
      error: `boom\n${'x'.repeat(500)}`,
    });
    const failed = fx.records.rows.get(job.analysisIds.gitleaks)!;
    expect(failed.status).toBe('failed');
    expect(failed.error).toHaveLength(200);
    expect(failed.error).not.toContain('\n');
  });

  it('complete closes the job and fails tools that never reported', async () => {
    const fx = fixture();
    await fx.jobs.enqueue(request());
    const { job } = (await fx.worker.claim('w1'))!;
    await fx.worker.saveResult(job.id, 'w1', { tool: 'trivy', status: 'completed', result: {} });
    expect(await fx.worker.complete(job.id, 'w2')).toEqual({ ok: false, error: 'lease_lost' });
    expect(await fx.worker.complete(job.id, 'w1')).toEqual({
      ok: true,
      value: { status: 'completed' },
    });
    expect(fx.records.rows.get(job.analysisIds.gitleaks)).toMatchObject({
      status: 'failed',
      error: 'no_result',
    });
    expect(await fx.worker.complete(job.id, 'w1')).toEqual({ ok: false, error: 'lease_lost' });
  });

  it('fail validates the body and reports retry or failed', async () => {
    const fx = fixture();
    await fx.jobs.enqueue(request());
    const { job } = (await fx.worker.claim('w1'))!;
    for (const body of [
      {},
      { code: 'Bad Code', retryable: true },
      { code: 'x', retryable: 'yes' },
      { code: 'a'.repeat(41), retryable: true },
    ]) {
      expect(await fx.worker.fail(job.id, 'w1', body)).toEqual({
        ok: false,
        error: 'invalid_request',
      });
    }
    expect(await fx.worker.fail(job.id, 'w2', { code: 'network', retryable: true })).toEqual({
      ok: false,
      error: 'lease_lost',
    });

    const retry = await fx.worker.fail(job.id, 'w1', { code: 'network', retryable: true });
    expect(retry).toMatchObject({ ok: true, value: { outcome: 'retry', attempt: 1 } });
    expect([...fx.records.rows.values()].map((row) => row.status)).toEqual(['queued', 'queued']);

    clock += 30_000;
    const again = (await fx.worker.claim('w1'))!;
    expect(
      await fx.worker.fail(again.job.id, 'w1', { code: 'clone_failed', retryable: false }),
    ).toMatchObject({
      ok: true,
      value: { outcome: 'failed' },
    });
    expect([...fx.records.rows.values()].map((row) => row.error)).toEqual([
      'clone_failed',
      'clone_failed',
    ]);
  });
});

describe('sanitizeError', () => {
  it('flattens, trims and bounds', () => {
    expect(sanitizeError('  a\u0000b\n\tc  ')).toBe('a b c');
    expect(sanitizeError('')).toBe('tool_failed');
    expect(sanitizeError('x'.repeat(300))).toHaveLength(200);
  });
});
