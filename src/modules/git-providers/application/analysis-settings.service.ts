import {
  AnalysisSettingsError,
  readOrganizationSettings,
  resolveAnalysisSettings,
  validateAnalysisTools,
  validateBranchPatterns,
  type AnalysisSettingsErrors,
  type EffectiveAnalysisSettings,
  type OrganizationAnalysisSettings,
  type ServiceAnalysisInput,
} from '../domain/analysis-settings';
import type { GitProviderSettingsRepositoryPort } from '../infrastructure/repositories/git-provider-settings.repository';
import type { ServiceAnalysisGateway } from './ports';

export type OrganizationSettingsInput = { branches: unknown; tools: unknown };
export type ServiceSettingsInput = {
  autoAnalyze: boolean;
  /** null inherits the organization's patterns */
  branches: unknown | null;
  tools: unknown;
};

/**
 * Analysis settings (ADR 0007): the organization defaults (`git_provider_settings`, one row per
 * organization, written on the first save and never on read) and the per-service override.
 *
 * Tools: when a service is created from a repository the organization's default tools are copied
 * into its `tools` column (`RepositoryAssignmentService`); from then on the service decides and
 * `updateServiceSettings` writes that column. Branches and `autoAnalyze` are inherited until the
 * service overrides them.
 */
export class AnalysisSettingsService {
  /** saves run one at a time, so two first saves cannot create two rows for one organization */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly settings: GitProviderSettingsRepositoryPort,
    private readonly services: ServiceAnalysisGateway,
    private readonly generateId: () => string = () => crypto.randomUUID(),
  ) {}

  async getOrganizationDefaults(organizationId: string): Promise<OrganizationAnalysisSettings> {
    return readOrganizationSettings(await this.settings.findByOrganization(organizationId));
  }

  /** Throws `AnalysisSettingsError('invalid', fields)` with a code per invalid field. */
  async updateOrganizationDefaults(
    organizationId: string,
    input: OrganizationSettingsInput,
  ): Promise<OrganizationAnalysisSettings> {
    const { branches, tools } = validate(input.branches, input.tools);
    return this.exclusive(async () => {
      const current = await this.settings.findByOrganization(organizationId);
      if (current) {
        await this.settings.update(current.id, { branches, tools });
      } else {
        const now = new Date().toISOString();
        await this.settings.create({
          id: this.generateId(),
          organizationId,
          branches,
          tools,
          createdAt: now,
          updatedAt: now,
        });
      }
      return { branches, tools };
    });
  }

  /** Saves `autoAnalyze` and branches in the override and the tools in the service's `tools`. */
  async updateServiceSettings(serviceId: string, input: ServiceSettingsInput): Promise<void> {
    const service = await this.services.find(serviceId);
    if (!service) throw new AnalysisSettingsError('not_found');
    const own = input.branches === null ? null : input.branches;
    const { branches, tools } = validate(own ?? [], input.tools);
    await this.services.updateAnalysis(serviceId, {
      analysisSettings: {
        autoAnalyze: input.autoAnalyze === true,
        branches: own === null ? null : branches,
      },
      tools,
    });
  }

  /** The settings that apply to a service of `organizationId`. */
  async effectiveForService(
    organizationId: string,
    service: ServiceAnalysisInput,
  ): Promise<EffectiveAnalysisSettings> {
    return resolveAnalysisSettings(await this.getOrganizationDefaults(organizationId), service);
  }

  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }
}

function validate(branches: unknown, tools: unknown) {
  const errors: AnalysisSettingsErrors = {};
  const checkedBranches = validateBranchPatterns(branches);
  const checkedTools = validateAnalysisTools(tools);
  if ('error' in checkedBranches) errors.branches = checkedBranches.error;
  if ('error' in checkedTools) errors.tools = checkedTools.error;
  if ('error' in checkedBranches || 'error' in checkedTools) {
    throw new AnalysisSettingsError('invalid', errors);
  }
  return { branches: checkedBranches.value, tools: checkedTools.value };
}
