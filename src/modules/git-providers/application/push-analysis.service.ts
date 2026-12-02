import { createLogger } from '#lib/server/logger';
import type { GitProviderId } from '../domain/git-provider';
import { shouldAnalyze, type AnalyzeDecision } from '../domain/analysis-settings';
import type { GitConnectionDomain } from '../domain/git-connection.domain';
import type { PushEvent } from '../domain/git-events';
import type { GitRepositoryRepositoryPort } from '../infrastructure/repositories/git-repository.repository';
import type { AnalysisSettingsService } from './analysis-settings.service';
import type { ServiceGateway } from './ports';

const log = createLogger('git-push');

/** A push that passed `shouldAnalyze`: what the analysis queue needs to enqueue a job. */
export type AcceptedPush = {
  organizationId: string;
  projectId: string;
  provider: GitProviderId;
  connectionId: string;
  repositoryId: string;
  serviceId: string;
  branch: string;
  sha: string;
  tools: string[];
};

/**
 * Evaluates a push webhook: finds the catalog repository and its service, resolves the effective
 * settings and decides with `shouldAnalyze`. Accepted pushes
 * go to `onPushAccepted` (the analysis queue). Never throws: a failing push must
 * not fail the webhook delivery.
 */
export class PushAnalysisService {
  constructor(
    private readonly repositories: Pick<GitRepositoryRepositoryPort, 'findByExternalId'>,
    private readonly services: Pick<ServiceGateway, 'find'>,
    private readonly settings: Pick<AnalysisSettingsService, 'effectiveForService'>,
    private readonly onPushAccepted: (push: AcceptedPush) => void | Promise<void> = () => {},
  ) {}

  async handle(connection: GitConnectionDomain, event: PushEvent): Promise<AnalyzeDecision | null> {
    const context = {
      connectionId: connection.id,
      repositoryId: event.repository.externalId,
      branch: event.branch,
      sha: event.sha,
    };
    try {
      const repository = await this.repositories.findByExternalId(
        connection.id,
        event.repository.externalId,
      );
      const service = repository?.serviceId ? await this.services.find(repository.serviceId) : null;
      if (!repository || !service) {
        // unknown to the catalog, or its service is gone
        const decision = shouldAnalyze(event, null, { autoAnalyze: true, branches: [] });
        this.logDecision(context, decision);
        return decision;
      }

      const effective = await this.settings.effectiveForService(connection.organizationId, {
        tools: service.tools ?? [],
        analysisSettings: service.analysisSettings ?? null,
      });
      const decision = shouldAnalyze(event, repository, effective);
      this.logDecision(context, decision);
      if (decision.analyze) {
        await this.onPushAccepted({
          organizationId: connection.organizationId,
          projectId: service.projectId,
          provider: repository.provider,
          connectionId: connection.id,
          repositoryId: repository.id,
          serviceId: service.id,
          branch: event.branch,
          sha: event.sha,
          tools: effective.tools,
        });
      }
      return decision;
    } catch (error) {
      log.error({ err: error, ...context }, '[git-push] evaluating a push failed');
      return null;
    }
  }

  private logDecision(context: object, decision: AnalyzeDecision) {
    log.info({ ...context, analyze: decision.analyze, reason: decision.reason }, '[git-push] push evaluated');
  }
}
