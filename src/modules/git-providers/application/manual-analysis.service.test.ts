import { describe, expect, it, vi } from 'vitest';
import { InMemoryGitRepositoryRepository } from '../infrastructure/repositories/in-memory.repositories';
import { ManualAnalysisService } from './manual-analysis.service';
import type { ServiceRef } from './ports';

function fixture(service: Partial<ServiceRef> | null = {}) {
  const repositories = new InMemoryGitRepositoryRepository();
  repositories.rows.push({
    id: 'repo-1',
    connectionId: 'conn-1',
    provider: 'github',
    defaultBranch: 'develop',
  } as never);
  const enqueue = vi.fn(async () => ({ queued: true as const, jobId: 'job-1', coalesced: false }));
  let now = 1_000_000;
  const manual = new ManualAnalysisService(
    { enqueue },
    {
      find: async (id) =>
        service && id === 'svc-1'
          ? {
              id: 'svc-1',
              projectId: 'project-1',
              slug: 'api',
              name: 'api',
              source: { provider: 'github', connectionId: 'conn-1', repositoryId: 'repo-1' },
              tools: ['trivy'],
              ...service,
            }
          : null,
    },
    { find: async () => ({ id: 'project-1', name: 'p', slug: 'p', organizationId: 'org-1' }) },
    repositories,
    {
      effectiveForService: async (_org, input) => ({
        autoAnalyze: true,
        branches: [],
        tools: input.tools as never,
        branchesSource: 'organization' as const,
      }),
    },
    () => now,
  );
  return { manual, enqueue, advance: (ms: number) => (now += ms) };
}

describe('ManualAnalysisService', () => {
  it('queues the default branch with the manual trigger', async () => {
    const fx = fixture();
    expect(await fx.manual.analyzeNow('svc-1')).toMatchObject({ queued: true });
    expect(fx.enqueue).toHaveBeenCalledWith({
      organizationId: 'org-1',
      projectId: 'project-1',
      serviceId: 'svc-1',
      connectionId: 'conn-1',
      repositoryId: 'repo-1',
      provider: 'github',
      branch: 'develop',
      sha: null,
      tools: ['trivy'],
      trigger: 'manual',
    });
  });

  it('allows one request per service and minute', async () => {
    const fx = fixture();
    await fx.manual.analyzeNow('svc-1');
    fx.advance(20_000);
    expect(await fx.manual.analyzeNow('svc-1')).toEqual({
      queued: false,
      reason: 'rate_limited',
      retryAfterSeconds: 40,
    });
    expect(fx.enqueue).toHaveBeenCalledTimes(1);
    fx.advance(40_000);
    expect(await fx.manual.analyzeNow('svc-1')).toMatchObject({ queued: true });
  });

  it('does not count a request that was not queued against the limit', async () => {
    const fx = fixture();
    fx.enqueue.mockResolvedValueOnce({ queued: false, reason: 'disabled' } as never);
    expect(await fx.manual.analyzeNow('svc-1')).toEqual({ queued: false, reason: 'disabled' });
    expect(await fx.manual.analyzeNow('svc-1')).toMatchObject({ queued: true });
  });

  it('refuses unknown services and services without a repository', async () => {
    expect(await fixture(null).manual.analyzeNow('svc-1')).toEqual({
      queued: false,
      reason: 'not_found',
    });
    expect(await fixture({ source: null }).manual.analyzeNow('svc-1')).toEqual({
      queued: false,
      reason: 'not_connected',
    });
  });
});
