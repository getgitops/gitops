import { describe, expect, it, vi } from 'vitest';
import { pushAcceptedHandler, repositoryAssignedHandler } from './analysis-triggers';
import type { ServiceRef } from './ports';

const service: ServiceRef = {
  id: 'svc-1',
  projectId: 'project-1',
  slug: 'api',
  name: 'api',
  source: { provider: 'github', connectionId: 'conn-1', repositoryId: 'repo-1' },
  tools: ['trivy', 'syft'],
};

const assignment = {
  organizationId: 'org-1',
  projectId: 'project-1',
  serviceId: 'svc-1',
  repositoryId: 'repo-1',
  connectionId: 'conn-1',
  provider: 'github' as const,
  defaultBranch: 'main',
};

describe('analysis triggers', () => {
  it('an accepted push is queued with the push trigger', async () => {
    const enqueue = vi.fn();
    await pushAcceptedHandler({ enqueue })({
      organizationId: 'org-1',
      projectId: 'project-1',
      provider: 'github',
      connectionId: 'conn-1',
      repositoryId: 'repo-1',
      serviceId: 'svc-1',
      branch: 'release/1.0',
      sha: 'c'.repeat(40),
      tools: ['trivy'],
    });
    expect(enqueue).toHaveBeenCalledWith({
      organizationId: 'org-1',
      projectId: 'project-1',
      serviceId: 'svc-1',
      connectionId: 'conn-1',
      repositoryId: 'repo-1',
      provider: 'github',
      branch: 'release/1.0',
      sha: 'c'.repeat(40),
      tools: ['trivy'],
      trigger: 'push',
    });
  });

  it('an assigned repository gets an initial_sync of its default branch, HEAD resolved by the worker', async () => {
    const enqueue = vi.fn(async () => ({ queued: true as const, jobId: 'j', coalesced: false }));
    const settings = {
      effectiveForService: vi.fn(async () => ({
        autoAnalyze: true,
        branches: [],
        tools: ['trivy', 'syft'] as ('trivy' | 'syft')[],
        branchesSource: 'organization' as const,
      })),
    };
    const queued = await repositoryAssignedHandler(
      { enqueue },
      { find: async () => service },
      settings,
    )(assignment);
    expect(queued).toBe(true);
    expect(enqueue).toHaveBeenCalledWith({
      organizationId: 'org-1',
      projectId: 'project-1',
      serviceId: 'svc-1',
      connectionId: 'conn-1',
      repositoryId: 'repo-1',
      provider: 'github',
      branch: 'main',
      sha: null,
      tools: ['trivy', 'syft'],
      trigger: 'initial_sync',
    });
  });

  it('skips the initial analysis when automatic analysis is off or the service is gone', async () => {
    const enqueue = vi.fn();
    const off = {
      effectiveForService: async () => ({
        autoAnalyze: false,
        branches: [],
        tools: ['trivy'] as 'trivy'[],
        branchesSource: 'organization' as const,
      }),
    };
    expect(
      await repositoryAssignedHandler({ enqueue }, { find: async () => service }, off)(assignment),
    ).toBe(false);
    expect(
      await repositoryAssignedHandler({ enqueue }, { find: async () => null }, off)(assignment),
    ).toBe(false);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('reports false when the queue did not take the initial analysis', async () => {
    const enqueue = vi.fn(async () => ({ queued: false as const, reason: 'disabled' as const }));
    const on = {
      effectiveForService: async () => ({
        autoAnalyze: true,
        branches: [],
        tools: ['trivy'] as 'trivy'[],
        branchesSource: 'organization' as const,
      }),
    };
    expect(
      await repositoryAssignedHandler({ enqueue }, { find: async () => service }, on)(assignment),
    ).toBe(false);
  });
});
