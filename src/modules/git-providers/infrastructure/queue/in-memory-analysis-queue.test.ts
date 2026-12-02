import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnqueueJobInput, FailOutcome } from '../../domain/analysis-job';
import { InMemoryAnalysisQueue } from './in-memory-analysis-queue';

let clock = 0;
const advance = (ms: number) => (clock += ms);
let counter = 0;

function input(extra: Partial<EnqueueJobInput> = {}): EnqueueJobInput {
  counter += 1;
  return {
    organizationId: 'org-1',
    projectId: 'project-1',
    serviceId: `svc-${counter}`,
    connectionId: 'conn-1',
    repositoryId: `repo-${counter}`,
    provider: 'github',
    ref: 'main',
    sha: 'a'.repeat(40),
    tools: ['trivy'],
    trigger: 'push',
    analysisIds: { trivy: `an-${counter}` },
    ...extra,
  };
}

function create(options: Partial<ConstructorParameters<typeof InMemoryAnalysisQueue>[0]> = {}) {
  return new InMemoryAnalysisQueue({
    initialSyncConcurrency: 2,
    maxPending: 1000,
    now: () => clock,
    ...options,
  });
}

beforeEach(() => {
  clock = Date.parse('2026-01-01T00:00:00Z');
  counter = 0;
});

describe('InMemoryAnalysisQueue', () => {
  it('coalesces pending jobs of the same service and branch', async () => {
    const queue = create();
    const first = await queue.enqueue(
      input({
        serviceId: 'svc',
        sha: 'one',
        tools: ['trivy', 'gitleaks'],
        analysisIds: { trivy: 'a1', gitleaks: 'a2' },
      }),
    );
    const second = await queue.enqueue(
      input({
        serviceId: 'svc',
        sha: 'two',
        tools: ['trivy', 'syft'],
        analysisIds: { trivy: 'b1', syft: 'b2' },
      }),
    );
    expect(first.outcome).toBe('enqueued');
    expect(second.outcome).toBe('coalesced');
    if (first.outcome === 'rejected' || second.outcome === 'rejected') throw new Error('rejected');
    expect(second.job.id).toBe(first.job.id);
    expect(second.job.sha).toBe('two');
    expect(second.job.tools).toEqual(['trivy', 'syft']);
    // the analysis already created for trivy is kept, syft gets the new id
    expect(second.job.analysisIds).toEqual({ trivy: 'a1', syft: 'b2' });
    expect(second.previous?.sha).toBe('one');
    expect((await queue.stats()).pending).toBe(1);

    // another branch of the same service is another job
    expect((await queue.enqueue(input({ serviceId: 'svc', ref: 'develop' }))).outcome).toBe(
      'enqueued',
    );
  });

  it('keeps the higher priority when a push coalesces into a pending initial sync', async () => {
    const queue = create();
    await queue.enqueue(input({ serviceId: 'svc', trigger: 'initial_sync', sha: null }));
    const result = await queue.enqueue(input({ serviceId: 'svc', trigger: 'push' }));
    if (result.outcome === 'rejected') throw new Error('rejected');
    expect(result.job.trigger).toBe('push');
    const again = await queue.enqueue(
      input({ serviceId: 'svc', trigger: 'initial_sync', sha: null }),
    );
    if (again.outcome === 'rejected') throw new Error('rejected');
    expect(again.job.trigger).toBe('push');
  });

  it('queues a new pending job while another one of the same service and branch runs, and runs them one at a time', async () => {
    const queue = create();
    await queue.enqueue(input({ serviceId: 'svc', sha: 'one' }));
    const running = await queue.claim('w1', 60);
    const next = await queue.enqueue(input({ serviceId: 'svc', sha: 'two' }));
    expect(next.outcome).toBe('enqueued');
    expect(await queue.claim('w2', 60)).toBeNull();
    await queue.complete(running!.id, 'w1');
    expect((await queue.claim('w2', 60))?.sha).toBe('two');
  });

  it('hands out manual before push before initial_sync, FIFO inside each priority', async () => {
    const queue = create();
    const order = [
      ['i1', 'initial_sync'],
      ['p1', 'push'],
      ['i2', 'initial_sync'],
      ['m1', 'manual'],
      ['p2', 'push'],
    ] as const;
    for (const [serviceId, trigger] of order) await queue.enqueue(input({ serviceId, trigger }));
    const claimed: string[] = [];
    for (let index = 0; index < order.length; index += 1) {
      claimed.push((await queue.claim('w', 60))!.serviceId);
    }
    expect(claimed).toEqual(['m1', 'p1', 'p2', 'i1', 'i2']);
    expect(await queue.claim('w', 60)).toBeNull();
  });

  it('limits running initial syncs per organization without blocking other work', async () => {
    const queue = create({ initialSyncConcurrency: 2 });
    for (const serviceId of ['i1', 'i2', 'i3']) {
      await queue.enqueue(input({ serviceId, trigger: 'initial_sync' }));
    }
    await queue.enqueue(
      input({ serviceId: 'other-org', organizationId: 'org-2', trigger: 'initial_sync' }),
    );
    const first = await queue.claim('w1', 60);
    const second = await queue.claim('w2', 60);
    expect([first?.serviceId, second?.serviceId]).toEqual(['i1', 'i2']);
    // org-1 is at its limit: its third initial sync waits, org-2's does not
    expect((await queue.claim('w3', 60))?.serviceId).toBe('other-org');
    expect(await queue.claim('w4', 60)).toBeNull();
    // a push of org-1 is not an initial sync and goes through
    await queue.enqueue(input({ serviceId: 'push-1', trigger: 'push' }));
    expect((await queue.claim('w4', 60))?.serviceId).toBe('push-1');
    // finishing one frees a slot
    await queue.complete(first!.id, 'w1');
    expect((await queue.claim('w5', 60))?.serviceId).toBe('i3');
  });

  it('never gives the same job to two concurrent claims', async () => {
    const queue = create();
    await queue.enqueue(input());
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, index) => queue.claim(`w${index}`, 60)),
    );
    expect(results.filter(Boolean)).toHaveLength(1);

    for (let index = 0; index < 5; index += 1) await queue.enqueue(input());
    const batch = await Promise.all(
      Array.from({ length: 12 }, (_, index) => queue.claim(`b${index}`, 60)),
    );
    const ids = batch.filter(Boolean).map((job) => job!.id);
    expect(ids).toHaveLength(5);
    expect(new Set(ids).size).toBe(5);
  });

  it('retries retryable failures with backoff and gives up after 3 attempts', async () => {
    const queue = create();
    await queue.enqueue(input());

    let job = (await queue.claim('w', 60))!;
    expect(job.attempt).toBe(1);
    const first = await queue.fail(job.id, 'w', { code: 'provider_unavailable', retryable: true });
    expect(first?.outcome).toBe('retry');
    expect(await queue.claim('w', 60)).toBeNull();
    advance(29_000);
    expect(await queue.claim('w', 60)).toBeNull();
    advance(1_000);

    job = (await queue.claim('w', 60))!;
    expect(job.attempt).toBe(2);
    await queue.fail(job.id, 'w', { code: 'network', retryable: true });
    advance(119_000);
    expect(await queue.claim('w', 60)).toBeNull();
    advance(1_000);

    job = (await queue.claim('w', 60))!;
    expect(job.attempt).toBe(3);
    const last = await queue.fail(job.id, 'w', { code: 'network', retryable: true });
    expect(last).toMatchObject({ outcome: 'failed', code: 'network' });
    expect(await queue.stats()).toMatchObject({ pending: 0, running: 0 });
  });

  it('fails right away when the error is not retryable', async () => {
    const queue = create();
    await queue.enqueue(input());
    const job = (await queue.claim('w', 60))!;
    expect(await queue.fail(job.id, 'w', { code: 'clone_failed', retryable: false })).toMatchObject(
      {
        outcome: 'failed',
        code: 'clone_failed',
      },
    );
    expect(await queue.claim('w', 60)).toBeNull();
  });

  it('only the worker holding the lease can heartbeat, complete or fail', async () => {
    const queue = create();
    await queue.enqueue(input());
    const job = (await queue.claim('w1', 60))!;
    expect(await queue.heartbeat(job.id, 'w2')).toBeNull();
    expect(await queue.complete(job.id, 'w2')).toBeNull();
    expect(await queue.fail(job.id, 'w2', { code: 'x', retryable: false })).toBeNull();
    expect(await queue.heartbeat('missing', 'w1')).toBeNull();

    advance(50_000);
    const beat = await queue.heartbeat(job.id, 'w1');
    expect(Date.parse(beat!.leaseExpiresAt)).toBe(clock + 60_000);
    expect(await queue.complete(job.id, 'w1')).toMatchObject({ id: job.id });
    expect(await queue.complete(job.id, 'w1')).toBeNull();
  });

  it('puts a job with an expired lease back in the queue as a transient error', async () => {
    const reaped: FailOutcome[][] = [];
    const queue = create({ onReaped: (outcomes) => reaped.push(outcomes) });
    await queue.enqueue(input());
    const job = (await queue.claim('w1', 60))!;
    expect(await queue.claim('w2', 60)).toBeNull();

    advance(61_000);
    // the lazy check on claim notices it, but the retry waits for its backoff
    expect(await queue.claim('w2', 60)).toBeNull();
    expect(reaped).toHaveLength(1);
    expect(reaped[0][0]).toMatchObject({ outcome: 'retry', job: { id: job.id, attempt: 1 } });
    expect(await queue.heartbeat(job.id, 'w1')).toBeNull();

    advance(30_000);
    const again = await queue.claim('w2', 60);
    expect(again).toMatchObject({ id: job.id, attempt: 2, workerId: 'w2' });
  });

  it('reapExpired returns what it did and does not report it twice', async () => {
    const onReaped = vi.fn();
    const queue = create({ onReaped });
    await queue.enqueue(input());
    await queue.claim('w1', 10);
    advance(11_000);
    const outcomes = await queue.reapExpired();
    expect(outcomes).toHaveLength(1);
    expect(onReaped).not.toHaveBeenCalled();
    expect(await queue.reapExpired()).toEqual([]);
  });

  it('fails an expired job for good after the last attempt, and drops it if a newer one supersedes it', async () => {
    const queue = create();
    await queue.enqueue(input({ serviceId: 'a' }));
    let outcomes: FailOutcome[] = [];
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      expect((await queue.claim('w', 10))?.attempt).toBe(attempt);
      advance(11_000);
      outcomes = await queue.reapExpired();
      advance(120_000);
    }
    expect(outcomes[0]).toMatchObject({ outcome: 'failed', code: 'lease_expired' });

    await queue.enqueue(input({ serviceId: 'b', sha: 'old' }));
    await queue.claim('w', 10);
    await queue.enqueue(input({ serviceId: 'b', sha: 'new' }));
    advance(11_000);
    const [superseded] = await queue.reapExpired();
    expect(superseded).toMatchObject({ outcome: 'failed', code: 'superseded' });
    expect((await queue.claim('w', 10))?.sha).toBe('new');
  });

  it('rejects when full, but a manual or push job replaces the oldest pending initial sync', async () => {
    const queue = create({ maxPending: 2 });
    await queue.enqueue(input({ serviceId: 'i1', trigger: 'initial_sync' }));
    await queue.enqueue(input({ serviceId: 'i2', trigger: 'initial_sync' }));
    expect(await queue.enqueue(input({ serviceId: 'i3', trigger: 'initial_sync' }))).toEqual({
      outcome: 'rejected',
      reason: 'queue_full',
    });

    const pushed = await queue.enqueue(input({ serviceId: 'p1', trigger: 'push' }));
    expect(pushed.outcome === 'enqueued' && pushed.evicted?.serviceId).toBe('i1');
    const manual = await queue.enqueue(input({ serviceId: 'm1', trigger: 'manual' }));
    expect(manual.outcome === 'enqueued' && manual.evicted?.serviceId).toBe('i2');

    // nothing left to evict
    expect(await queue.enqueue(input({ serviceId: 'p2', trigger: 'push' }))).toEqual({
      outcome: 'rejected',
      reason: 'queue_full',
    });
    // a coalesced enqueue does not grow the queue, so it is fine when full
    expect(
      (await queue.enqueue(input({ serviceId: 'p1', trigger: 'push', sha: 'newer' }))).outcome,
    ).toBe('coalesced');
  });

  it('reports stats', async () => {
    const queue = create();
    await queue.enqueue(input({ trigger: 'push' }));
    await queue.enqueue(input({ trigger: 'initial_sync' }));
    await queue.claim('w', 60);
    advance(5_000);
    expect(await queue.stats()).toEqual({
      pending: 1,
      running: 1,
      pendingByTrigger: { manual: 0, push: 0, initial_sync: 1 },
      runningByTrigger: { manual: 0, push: 1, initial_sync: 0 },
      oldestPendingSeconds: 5,
    });
  });

  it('jobs are plain serializable data', async () => {
    const queue = create();
    await queue.enqueue(input());
    const job = (await queue.claim('w', 60))!;
    expect(JSON.parse(JSON.stringify(job))).toEqual(JSON.parse(JSON.stringify({ ...job })));
    expect(Object.keys(job)).not.toContain('token');
  });
});
