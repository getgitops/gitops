import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RecordingEventBus } from '#lib/server/events/testing';
import { InMemoryAnalysisQueue } from '../infrastructure/queue/in-memory-analysis-queue';
import { InMemoryGitRepositoryRepository } from '../infrastructure/repositories/in-memory.repositories';
import { AnalysisJobService, type AnalysisRequest } from './analysis-jobs.service';
import type { AnalysisRecordsGateway } from './ports';

type Row = {
  id: string;
  serviceId: string;
  tool: string;
  status: string;
  error: string | null;
  trigger: string;
  gitInfo: Record<string, unknown>;
  result?: unknown;
};

/** Behaves like the code-report side: `failMany` only touches open rows. */
class FakeRecords implements AnalysisRecordsGateway {
  rows = new Map<string, Row>();
  interrupted = 0;
  writes: string[] = [];

  async createQueued(items: Parameters<AnalysisRecordsGateway['createQueued']>[0]) {
    if (items.length) this.writes.push(`create:${items.length}`);
    for (const item of items) {
      this.rows.set(item.id, { ...item, status: 'queued', error: null });
    }
  }
  async markQueued(
    ids: string[],
    changes: { gitInfo?: Record<string, unknown>; trigger?: string } = {},
  ) {
    this.writes.push(`queued:${ids.length}`);
    for (const id of ids)
      Object.assign(this.rows.get(id)!, { ...changes, status: 'queued', error: null });
  }
  async markInProgress(ids: string[]) {
    this.writes.push(`in_progress:${ids.length}`);
    for (const id of ids) Object.assign(this.rows.get(id)!, { status: 'in_progress' });
  }
  async failMany(ids: string[], error: string) {
    for (const id of ids) {
      const row = this.rows.get(id);
      if (row && (row.status === 'queued' || row.status === 'in_progress')) {
        Object.assign(row, { status: 'failed', error });
      }
    }
  }
  async deleteMany(ids: string[]) {
    for (const id of ids) this.rows.delete(id);
  }
  async saveResult(analysisId: string, input: { result: unknown; commit?: string }) {
    const row = this.rows.get(analysisId)!;
    if (row.status !== 'queued' && row.status !== 'in_progress') throw new Error('Analysis is not open');
    Object.assign(row, { status: 'completed', result: input.result });
  }
  async setCommit(ids: string[], commit: string) {
    for (const id of ids) this.rows.get(id)!.gitInfo.commit = commit;
  }
  async failInterrupted() {
    return this.interrupted;
  }
  byTool(tool: string, serviceId?: string) {
    return [...this.rows.values()].filter(
      (row) => row.tool === tool && (!serviceId || row.serviceId === serviceId),
    );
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
  sha: 'a'.repeat(40),
  tools: ['trivy', 'gitleaks'],
  trigger: 'push',
  ...extra,
});

let clock = 0;

function fixture(options: { enabled?: boolean; maxPending?: number } = {}) {
  const records = new FakeRecords();
  const events = new RecordingEventBus();
  const repositories = new InMemoryGitRepositoryRepository();
  repositories.rows.push({
    id: 'repo-1',
    htmlUrl: 'https://github.test/acme/api',
  } as never);
  const queue = new InMemoryAnalysisQueue({
    initialSyncConcurrency: 2,
    maxPending: options.maxPending ?? 1000,
    now: () => clock,
  });
  const service = new AnalysisJobService(
    queue,
    records,
    repositories,
    () => options.enabled ?? true,
    events,
  );
  return { records, queue, service, events };
}

beforeEach(() => {
  clock = Date.parse('2026-01-01T00:00:00Z');
});

describe('AnalysisJobService', () => {
  it('does nothing when the workers are disabled', async () => {
    const fx = fixture({ enabled: false });
    expect(await fx.service.enqueue(request())).toEqual({ queued: false, reason: 'disabled' });
    expect(fx.records.rows.size).toBe(0);
    expect((await fx.queue.stats()).pending).toBe(0);
    expect(await fx.service.claim('w', 60)).toBeNull();
  });

  it('publishes analysis.queued once per job, after its rows are written', async () => {
    const fx = fixture();
    const result = await fx.service.enqueue(request({ trigger: 'manual' }));

    expect(fx.events.types()).toEqual(['code_report.analysis.queued']);
    const [event] = fx.events.ofType('code_report.analysis.queued');
    expect(event.scope).toEqual({ organizationId: 'org-1', projectId: 'project-1' });
    expect(event.payload).toEqual({
      jobId: result.queued ? result.jobId : '',
      serviceId: 'svc-1',
      repositoryId: 'repo-1',
      tools: ['trivy', 'gitleaks'],
      analysisIds: [...fx.records.rows.keys()],
      trigger: 'manual',
      gitInfo: {
        repositoryUrl: 'https://github.test/acme/api',
        branch: 'main',
        commit: 'a'.repeat(40),
        version: null,
      },
      coalesced: false,
    });
  });

  it('marks a coalesced job in analysis.queued', async () => {
    const fx = fixture();
    await fx.service.enqueue(request());
    await fx.service.enqueue(request({ sha: 'b'.repeat(40) }));

    expect(fx.events.ofType('code_report.analysis.queued').map((e) => e.payload.coalesced)).toEqual(
      [false, true],
    );
  });

  it('publishes nothing when nothing was queued', async () => {
    const disabled = fixture({ enabled: false });
    await disabled.service.enqueue(request());
    const noTools = fixture();
    await noTools.service.enqueue(request({ tools: [] }));
    expect(disabled.events.events).toEqual([]);
    expect(noTools.events.events).toEqual([]);
  });

  it('creates one queued analysis per tool, in a single write', async () => {
    const fx = fixture();
    const result = await fx.service.enqueue(request());
    expect(result).toMatchObject({ queued: true, coalesced: false });
    expect(fx.records.writes).toEqual(['create:2']);
    expect([...fx.records.rows.values()]).toEqual([
      expect.objectContaining({
        tool: 'trivy',
        status: 'queued',
        trigger: 'push',
        serviceId: 'svc-1',
        gitInfo: {
          branch: 'main',
          commit: 'a'.repeat(40),
          repositoryUrl: 'https://github.test/acme/api',
        },
      }),
      expect.objectContaining({ tool: 'gitleaks', status: 'queued' }),
    ]);
  });

  it('does not queue without tools', async () => {
    const fx = fixture();
    expect(await fx.service.enqueue(request({ tools: [] }))).toEqual({
      queued: false,
      reason: 'no_tools',
    });
  });

  it('coalescing updates the queued analyses instead of creating new ones', async () => {
    const fx = fixture();
    await fx.service.enqueue(request({ trigger: 'initial_sync', sha: null }));
    const [trivyBefore] = fx.records.byTool('trivy');
    const result = await fx.service.enqueue(
      request({ sha: 'b'.repeat(40), tools: ['trivy', 'syft'] }),
    );
    expect(result).toMatchObject({ queued: true, coalesced: true });

    // trivy kept (new git info and trigger), gitleaks dropped, syft created
    expect(fx.records.byTool('trivy')).toHaveLength(1);
    expect(fx.records.byTool('trivy')[0]).toMatchObject({
      id: trivyBefore.id,
      trigger: 'push',
      gitInfo: expect.objectContaining({ commit: 'b'.repeat(40) }),
    });
    expect(fx.records.byTool('gitleaks')).toHaveLength(0);
    expect(fx.records.byTool('syft')[0]).toMatchObject({ status: 'queued' });
    expect((await fx.queue.stats()).pending).toBe(1);
  });

  it('claim moves the analyses to in_progress', async () => {
    const fx = fixture();
    await fx.service.enqueue(request());
    const job = await fx.service.claim('w1', 60);
    expect(job?.tools).toEqual(['trivy', 'gitleaks']);
    expect([...fx.records.rows.values()].map((row) => row.status)).toEqual([
      'in_progress',
      'in_progress',
    ]);
    expect(fx.records.writes.filter((write) => write.startsWith('in_progress'))).toEqual([
      'in_progress:2',
    ]);
  });

  it('a retryable failure sends the analyses back to queued, a final one fails them with the code', async () => {
    const fx = fixture();
    await fx.service.enqueue(request());
    let job = (await fx.service.claim('w1', 60))!;
    await fx.service.fail(job.id, 'w1', { code: 'network', retryable: true });
    expect([...fx.records.rows.values()].map((row) => row.status)).toEqual(['queued', 'queued']);

    clock += 30_000;
    job = (await fx.service.claim('w1', 60))!;
    await fx.service.fail(job.id, 'w1', { code: 'clone_failed', retryable: false });
    expect([...fx.records.rows.values()].map((row) => [row.status, row.error])).toEqual([
      ['failed', 'clone_failed'],
      ['failed', 'clone_failed'],
    ]);
  });

  it('an expired lease returns the analyses to queued', async () => {
    const fx = fixture();
    await fx.service.enqueue(request());
    await fx.service.claim('w1', 10);
    clock += 11_000;
    const outcomes = await fx.service.reapExpired();
    expect(outcomes).toHaveLength(1);
    expect([...fx.records.rows.values()].map((row) => row.status)).toEqual(['queued', 'queued']);
  });

  it('the lazy lease check inside claim also updates the analyses', async () => {
    const records = new FakeRecords();
    const slot: { handler?: (outcomes: never[]) => void } = {};
    const queue = new InMemoryAnalysisQueue({
      initialSyncConcurrency: 2,
      maxPending: 10,
      now: () => clock,
      onReaped: (outcomes) => slot.handler?.(outcomes as never),
    });
    const service = new AnalysisJobService(
      queue,
      records,
      new InMemoryGitRepositoryRepository(),
      () => true,
    );
    slot.handler = (outcomes) => service.handleReaped(outcomes);
    await service.enqueue(request());
    await service.claim('w1', 10);
    clock += 11_000;
    await service.claim('w2', 10);
    await service.stats();
    await service.enqueue(request({ serviceId: 'other' })); // runs after the queued update
    expect(records.byTool('trivy', 'svc-1')[0].status).toBe('queued');
  });

  it('completing fails analyses that never got a result', async () => {
    const fx = fixture();
    await fx.service.enqueue(request());
    const job = (await fx.service.claim('w1', 60))!;
    fx.records.rows.get(job.analysisIds.trivy)!.status = 'completed';
    await fx.service.complete(job.id, 'w1');
    expect(fx.records.byTool('trivy')[0].status).toBe('completed');
    expect(fx.records.byTool('gitleaks')[0]).toMatchObject({
      status: 'failed',
      error: 'no_result',
    });
  });

  it('a full queue rejects with a warning and drops the oldest initial sync for a push', async () => {
    const fx = fixture({ maxPending: 1 });
    await fx.service.enqueue(request({ serviceId: 'i1', trigger: 'initial_sync', sha: null }));
    expect(
      await fx.service.enqueue(request({ serviceId: 'i2', trigger: 'initial_sync', sha: null })),
    ).toEqual({
      queued: false,
      reason: 'queue_full',
    });
    expect(fx.records.byTool('trivy', 'i2')).toHaveLength(0);

    expect(await fx.service.enqueue(request({ serviceId: 'p1' }))).toMatchObject({ queued: true });
    expect(fx.records.byTool('trivy', 'i1')[0]).toMatchObject({
      status: 'failed',
      error: 'dropped',
    });
    expect(fx.records.byTool('trivy', 'p1')[0].status).toBe('queued');
  });

  it('marks interrupted analyses on startup', async () => {
    const fx = fixture();
    fx.records.interrupted = 3;
    expect(await fx.service.recoverInterrupted()).toBe(3);
  });

  it('survives a failing records write', async () => {
    const fx = fixture();
    vi.spyOn(fx.records, 'createQueued').mockRejectedValueOnce(new Error('GitDB down'));
    expect(await fx.service.enqueue(request())).toEqual({ queued: false, reason: 'failed' });
    expect(await fx.service.enqueue(request({ serviceId: 'svc-2' }))).toMatchObject({
      queued: true,
    });
  });
});
