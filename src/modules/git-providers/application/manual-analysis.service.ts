import type { ProjectGateway, ServiceGateway } from './ports';
import type { AnalysisSettingsService } from './analysis-settings.service';
import type { AnalysisJobService, EnqueueOutcome } from './analysis-jobs.service';
import type { GitRepositoryRepositoryPort } from '../infrastructure/repositories/git-repository.repository';

export const MANUAL_ANALYSIS_INTERVAL_MS = 60_000;

export type ManualAnalysisResult =
  | EnqueueOutcome
  | { queued: false; reason: 'not_found' | 'not_connected' }
  | { queued: false; reason: 'rate_limited'; retryAfterSeconds: number };

/** "Analyze now": the service's default branch, one request per service and minute (in memory). */
export class ManualAnalysisService {
  private readonly lastRequest = new Map<string, number>();

  constructor(
    private readonly jobs: Pick<AnalysisJobService, 'enqueue'>,
    private readonly services: Pick<ServiceGateway, 'find'>,
    private readonly projects: ProjectGateway,
    private readonly repositories: Pick<GitRepositoryRepositoryPort, 'findById'>,
    private readonly settings: Pick<AnalysisSettingsService, 'effectiveForService'>,
    private readonly now: () => number = Date.now,
  ) {}

  async analyzeNow(serviceId: string): Promise<ManualAnalysisResult> {
    const service = await this.services.find(serviceId);
    if (!service) return { queued: false, reason: 'not_found' };
    if (!service.source) return { queued: false, reason: 'not_connected' };
    const [project, repository] = await Promise.all([
      this.projects.find(service.projectId),
      this.repositories.findById(service.source.repositoryId),
    ]);
    if (!project?.organizationId || !repository) return { queued: false, reason: 'not_connected' };

    const now = this.now();
    const last = this.lastRequest.get(serviceId);
    if (last !== undefined && now - last < MANUAL_ANALYSIS_INTERVAL_MS) {
      return {
        queued: false,
        reason: 'rate_limited',
        retryAfterSeconds: Math.ceil((MANUAL_ANALYSIS_INTERVAL_MS - (now - last)) / 1000),
      };
    }

    const effective = await this.settings.effectiveForService(project.organizationId, {
      tools: service.tools ?? [],
      analysisSettings: service.analysisSettings ?? null,
    });
    const outcome = await this.jobs.enqueue({
      organizationId: project.organizationId,
      projectId: service.projectId,
      serviceId: service.id,
      connectionId: repository.connectionId,
      repositoryId: repository.id,
      provider: repository.provider,
      branch: repository.defaultBranch,
      sha: null,
      tools: effective.tools,
      trigger: 'manual',
    });
    if (outcome.queued) this.lastRequest.set(serviceId, now);
    return outcome;
  }
}
