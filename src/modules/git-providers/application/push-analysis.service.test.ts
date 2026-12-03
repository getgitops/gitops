import { describe, expect, it, vi } from 'vitest';
import { GitConnectionDomain } from '../domain/git-connection.domain';
import type { PushEvent } from '../domain/git-events';
import type { GitRepositoryRow } from '../domain/git-repository.domain';
import {
  InMemoryGitProviderSettingsRepository,
  InMemoryGitRepositoryRepository,
} from '../infrastructure/repositories/in-memory.repositories';
import { AnalysisSettingsService } from './analysis-settings.service';
import type { ServiceRef } from './ports';
import { PushAnalysisService } from './push-analysis.service';

const connection = new GitConnectionDomain({
  id: 'conn-1',
  organizationId: 'org-1',
  provider: 'github',
  name: 'acme',
  externalId: '1001',
  accountLogin: 'acme',
  accountType: 'organization',
  repositorySelection: 'all',
  status: 'active',
  createdBy: 'user-1',
  lastSyncedAt: null,
  lastError: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});

const event = (branch: string): PushEvent => ({
  type: 'push',
  installationExternalId: '1001',
  repository: { externalId: 'ext-1', fullName: 'acme/api', defaultBranch: 'main' },
  ref: `refs/heads/${branch}`,
  branch,
  sha: 'a'.repeat(40),
  before: 'b'.repeat(40),
  pusher: 'octo',
  headCommit: { message: 'secret message', timestamp: '2026-01-01T00:00:00Z' },
});

const repository: GitRepositoryRow = {
  id: 'repo-1',
  organizationId: 'org-1',
  connectionId: 'conn-1',
  provider: 'github',
  externalId: 'ext-1',
  fullName: 'acme/api',
  name: 'api',
  owner: 'acme',
  defaultBranch: 'main',
  private: true,
  archived: false,
  htmlUrl: 'https://github.test/acme/api',
  status: 'assigned',
  projectId: 'project-1',
  serviceId: 'svc-1',
  lastSyncedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

function createFixture(service: ServiceRef | null = baseService()) {
  const repositories = new InMemoryGitRepositoryRepository();
  repositories.rows.push({ ...repository });
  const settings = new InMemoryGitProviderSettingsRepository();
  const rows = service ? [service] : [];
  const services = {
    find: async (id: string) => rows.find((row) => row.id === id) ?? null,
    updateAnalysis: async () => {},
  };
  const onAccepted = vi.fn();
  const handler = new PushAnalysisService(
    repositories,
    services,
    new AnalysisSettingsService(settings, services),
    onAccepted,
  );
  return { repositories, settings, handler, onAccepted };
}

function baseService(extra: Partial<ServiceRef> = {}): ServiceRef {
  return {
    id: 'svc-1',
    projectId: 'project-1',
    slug: 'api',
    name: 'api',
    source: { provider: 'github', connectionId: 'conn-1', repositoryId: 'repo-1' },
    tools: ['trivy', 'sbom'],
    analysisSettings: null,
    ...extra,
  };
}

describe('PushAnalysisService', () => {
  it('accepts a push to the default branch and hands it over with the effective tools', async () => {
    const fx = createFixture();
    expect(await fx.handler.handle(connection, event('main'))).toEqual({ analyze: true, reason: 'ok' });
    expect(fx.onAccepted).toHaveBeenCalledWith({
      organizationId: 'org-1',
      projectId: 'project-1',
      provider: 'github',
      connectionId: 'conn-1',
      repositoryId: 'repo-1',
      serviceId: 'svc-1',
      branch: 'main',
      sha: 'a'.repeat(40),
      tools: ['trivy', 'syft'],
    });
  });

  it('ignores other branches and disabled services without handing them over', async () => {
    const fx = createFixture();
    expect((await fx.handler.handle(connection, event('feature/x')))?.reason).toBe('branch_not_matched');
    const off = createFixture(baseService({ analysisSettings: { autoAnalyze: false, branches: null } }));
    expect((await off.handler.handle(connection, event('main')))?.reason).toBe('auto_disabled');
    expect(fx.onAccepted).not.toHaveBeenCalled();
    expect(off.onAccepted).not.toHaveBeenCalled();
  });

  it('uses the organization patterns unless the service overrides them', async () => {
    const fx = createFixture();
    await new AnalysisSettingsService(fx.settings, { find: async () => null, updateAnalysis: async () => {} })
      .updateOrganizationDefaults('org-1', { branches: ['release/*'], tools: ['trivy'] });
    expect((await fx.handler.handle(connection, event('release/1.0')))?.analyze).toBe(true);
    expect((await fx.handler.handle(connection, event('main')))?.analyze).toBe(false);

    const own = createFixture(baseService({ analysisSettings: { autoAnalyze: true, branches: [] } }));
    await new AnalysisSettingsService(own.settings, { find: async () => null, updateAnalysis: async () => {} })
      .updateOrganizationDefaults('org-1', { branches: ['release/*'], tools: ['trivy'] });
    expect((await own.handler.handle(connection, event('main')))?.analyze).toBe(true);
  });

  it('does not analyze unknown, disconnected or archived repositories', async () => {
    const fx = createFixture();
    const other = event('main');
    other.repository.externalId = 'unknown';
    expect((await fx.handler.handle(connection, other))?.reason).toBe('not_assigned');

    fx.repositories.rows[0].status = 'disconnected';
    expect((await fx.handler.handle(connection, event('main')))?.reason).toBe('disconnected');
    fx.repositories.rows[0].status = 'assigned';
    fx.repositories.rows[0].archived = true;
    expect((await fx.handler.handle(connection, event('main')))?.reason).toBe('archived');
    expect(fx.onAccepted).not.toHaveBeenCalled();
  });

  it('treats a repository whose service is gone as not assigned', async () => {
    const fx = createFixture(null);
    expect((await fx.handler.handle(connection, event('main')))?.reason).toBe('not_assigned');
  });

  it('never throws', async () => {
    const fx = createFixture();
    fx.onAccepted.mockRejectedValue(new Error('boom'));
    expect(await fx.handler.handle(connection, event('main'))).toBeNull();
  });
});
