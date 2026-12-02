import { createLogger } from '#lib/server/logger';
import type { AnalysisJobService } from './analysis-jobs.service';
import type { AnalysisSettingsService } from './analysis-settings.service';
import type { AcceptedPush } from './push-analysis.service';
import type { RepositoryAssignment } from './repository-assignment.service';
import type { ServiceGateway } from './ports';

const log = createLogger('git-providers');

/** A push that passed `shouldAnalyze` is queued (coalescing with a pending one for the same branch). */
export function pushAcceptedHandler(jobs: Pick<AnalysisJobService, 'enqueue'>) {
  return async (push: AcceptedPush): Promise<void> => {
    await jobs.enqueue({
      organizationId: push.organizationId,
      projectId: push.projectId,
      serviceId: push.serviceId,
      connectionId: push.connectionId,
      repositoryId: push.repositoryId,
      provider: push.provider,
      branch: push.branch,
      sha: push.sha,
      tools: push.tools,
      trigger: 'push',
    });
  };
}

/**
 * First analysis of a repository just assigned to a project: its default branch, HEAD resolved by
 * the worker (`sha: null`). Services that turned automatic analysis off wait for "Analyze now".
 */
export function repositoryAssignedHandler(
  jobs: Pick<AnalysisJobService, 'enqueue'>,
  services: Pick<ServiceGateway, 'find'>,
  settings: Pick<AnalysisSettingsService, 'effectiveForService'>,
) {
  /** `true` when the first analysis was queued. */
  return async (assignment: RepositoryAssignment): Promise<boolean> => {
    const service = await services.find(assignment.serviceId);
    if (!service) return false;
    const effective = await settings.effectiveForService(assignment.organizationId, {
      tools: service.tools ?? [],
      analysisSettings: service.analysisSettings ?? null,
    });
    if (!effective.autoAnalyze) {
      log.debug({ ...assignment }, '[git-providers] automatic analysis off, no initial analysis');
      return false;
    }
    const outcome = await jobs.enqueue({
      organizationId: assignment.organizationId,
      projectId: assignment.projectId,
      serviceId: assignment.serviceId,
      connectionId: assignment.connectionId,
      repositoryId: assignment.repositoryId,
      provider: assignment.provider,
      branch: assignment.defaultBranch,
      sha: null,
      tools: effective.tools,
      trigger: 'initial_sync',
    });
    return outcome.queued;
  };
}
