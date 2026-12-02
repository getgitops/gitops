import { beforeEach, describe, expect, it } from 'vitest';
import { AnalysisSettingsError } from '../domain/analysis-settings';
import { InMemoryGitProviderSettingsRepository } from '../infrastructure/repositories/in-memory.repositories';
import { AnalysisSettingsService } from './analysis-settings.service';
import type { ServiceAnalysisGateway, ServiceRef } from './ports';

class FakeServices implements ServiceAnalysisGateway {
  rows: ServiceRef[] = [
    { id: 'svc-1', projectId: 'p', slug: 'api', name: 'api', source: null, tools: ['trivy'], analysisSettings: null },
  ];
  async find(id: string) {
    return this.rows.find((row) => row.id === id) ?? null;
  }
  async updateAnalysis(
    id: string,
    input: { analysisSettings: { autoAnalyze: boolean; branches: string[] | null }; tools: string[] },
  ) {
    const row = this.rows.find((candidate) => candidate.id === id)!;
    row.analysisSettings = input.analysisSettings;
    row.tools = input.tools;
  }
}

async function invalid(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AnalysisSettingsError);
    return error as AnalysisSettingsError;
  }
  throw new Error('expected an AnalysisSettingsError');
}

describe('AnalysisSettingsService', () => {
  let settings: InMemoryGitProviderSettingsRepository;
  let services: FakeServices;
  let service: AnalysisSettingsService;
  beforeEach(() => {
    settings = new InMemoryGitProviderSettingsRepository();
    services = new FakeServices();
    service = new AnalysisSettingsService(settings, services);
  });

  it('returns the defaults without writing anything', async () => {
    expect(await service.getOrganizationDefaults('org-1')).toEqual({
      branches: [],
      tools: ['trivy', 'syft', 'gitleaks'],
    });
    expect(settings.rows).toEqual([]);
  });

  it('creates the organization row once and updates it afterwards', async () => {
    await service.updateOrganizationDefaults('org-1', { branches: ['main', ' release/* '], tools: ['gitleaks'] });
    await Promise.all([
      service.updateOrganizationDefaults('org-1', { branches: ['develop'], tools: ['trivy', 'syft'] }),
      service.updateOrganizationDefaults('org-1', { branches: ['develop'], tools: ['trivy', 'syft'] }),
    ]);
    expect(settings.rows).toHaveLength(1);
    expect(await service.getOrganizationDefaults('org-1')).toEqual({
      branches: ['develop'],
      tools: ['trivy', 'syft'],
    });
    expect(await service.getOrganizationDefaults('org-2')).toMatchObject({ branches: [] });
  });

  it('reports an error per field and writes nothing', async () => {
    const error = await invalid(
      service.updateOrganizationDefaults('org-1', { branches: ['a b'], tools: [] }),
    );
    expect(error.fields).toEqual({ branches: 'branch_invalid', tools: 'tools_empty' });
    expect(settings.rows).toEqual([]);
    expect((await invalid(service.updateOrganizationDefaults('org-1', { branches: [], tools: ['x'] }))).fields).toEqual({ tools: 'tools_invalid' });
  });

  it('saves the override in the service and its tools in the tools column', async () => {
    await service.updateServiceSettings('svc-1', { autoAnalyze: false, branches: ['main'], tools: ['syft', 'trivy'] });
    expect(services.rows[0]).toMatchObject({
      tools: ['trivy', 'syft'],
      analysisSettings: { autoAnalyze: false, branches: ['main'] },
    });
    await service.updateServiceSettings('svc-1', { autoAnalyze: true, branches: null, tools: ['trivy'] });
    expect(services.rows[0].analysisSettings).toEqual({ autoAnalyze: true, branches: null });
  });

  it('validates service settings and unknown services', async () => {
    expect((await invalid(service.updateServiceSettings('svc-1', { autoAnalyze: true, branches: ['x y'], tools: ['trivy'] }))).fields).toEqual({ branches: 'branch_invalid' });
    expect((await invalid(service.updateServiceSettings('nope', { autoAnalyze: true, branches: null, tools: ['trivy'] }))).code).toBe('not_found');
  });

  it('resolves the effective settings of a service', async () => {
    await service.updateOrganizationDefaults('org-1', { branches: ['main', 'release/*'], tools: ['trivy', 'syft', 'gitleaks'] });
    expect(
      await service.effectiveForService('org-1', { tools: ['trivy'], analysisSettings: null }),
    ).toEqual({ autoAnalyze: true, branches: ['main', 'release/*'], tools: ['trivy'], branchesSource: 'organization' });
  });
});
