import { createHash } from 'node:crypto';
import { passwordService } from '../auth';
import {
  GitConnectionService,
  type GitProviderGateway,
} from './application/git-connection.service';
import { GitWebhookService } from './application/git-webhook.service';
import { GitRepositoryService } from './application/git-repository.service';
import { RepositoryAssignmentService } from './application/repository-assignment.service';
import { AnalysisSettingsService } from './application/analysis-settings.service';
import { PushAnalysisService } from './application/push-analysis.service';
import { pushAcceptedHandler, repositoryAssignedHandler } from './application/analysis-triggers';
import { AnalysisJobService } from './application/analysis-jobs.service';
import { AnalysisWorkerService } from './application/analysis-worker.service';
import { ManualAnalysisService } from './application/manual-analysis.service';
import type {
  AnalysisRecordsGateway,
  ProjectGateway,
  ServiceAnalysisGateway,
  ServiceGateway,
} from './application/ports';
import { QUEUE_TRIGGERS } from './domain/analysis-job';
import { readAnalysisWorkersConfig } from './infrastructure/config/analysis-workers.config';
import { getAnalysisQueueSlot } from './infrastructure/queue/analysis-queue.slot';
import { GitProviderSettingsRepository } from './infrastructure/repositories/git-provider-settings.repository';
import { GitRepositoryRepository } from './infrastructure/repositories/git-repository.repository';
import { codeReportAnalysisService, codeReportService } from '../code-report';
import { projectService } from '../projects';
import { eventBus } from '#lib/server/events';
import { createLogger } from '#lib/server/logger';
import { GitConnectionRepository } from './infrastructure/repositories/git-connection.repository';
import { installationManageUrl, type GitConnectionRow } from './domain/git-connection.domain';
import { GithubProvider } from './infrastructure/github/github-provider';
import { readGithubAppConfig } from './infrastructure/config/github-app.config';
import type { GitProvider, GitProviderId } from './domain/git-provider';

export * from './domain/git-provider';
export type { EnabledGithubAppConfig, GithubAppConfig } from './domain/github-app-config.domain';
export * from './domain/git-connection.domain';
export {
  GitConnectionService,
  type BeginConnectInput,
  type CompleteConnectInput,
  type GitProviderGateway,
} from './application/git-connection.service';
export * from './domain/git-events';
export * from './domain/git-repository.domain';
export * from './domain/service-match';
export * from './domain/analysis-settings';
export * from './domain/analysis-job';
export {
  AnalysisJobService,
  type AnalysisRequest,
  type EnqueueOutcome,
} from './application/analysis-jobs.service';
export {
  AnalysisWorkerService,
  sanitizeError,
  type WorkerClaim,
  type WorkerFailure,
} from './application/analysis-worker.service';
export {
  ManualAnalysisService,
  MANUAL_ANALYSIS_INTERVAL_MS,
  type ManualAnalysisResult,
} from './application/manual-analysis.service';
export { InMemoryAnalysisQueue } from './infrastructure/queue/in-memory-analysis-queue';
export { AnalysisSettingsService } from './application/analysis-settings.service';
export { PushAnalysisService, type AcceptedPush } from './application/push-analysis.service';
export { GitRepositoryService, errorCode } from './application/git-repository.service';
export {
  RepositoryAssignmentService,
  type AssignInput,
  type AssignResult,
  type LinkedService,
  type RepositoryAssignment,
} from './application/repository-assignment.service';
export { GitWebhookService, type GitEventHandlers } from './application/git-webhook.service';
export { processWebhookDeliveries, WebhookDeliveries } from './application/webhook-deliveries';
export { parseGithubEvent, verifyGithubSignature } from './infrastructure/github/github-webhook';
export { readGithubAppConfig } from './infrastructure/config/github-app.config';

let github: { fingerprint: string; provider: GithubProvider } | null = null;

/** The provider client, or null when it is not configured. Rebuilt only when its config changes. */
export function getGitProvider(provider: GitProviderId): GitProvider | null {
  switch (provider) {
    case 'github': {
      const config = readGithubAppConfig();
      if (!config.enabled) return null;
      const fingerprint = createHash('sha256').update(JSON.stringify(config)).digest('hex');
      if (github?.fingerprint !== fingerprint) {
        github = { fingerprint, provider: new GithubProvider(config) };
      }
      return github.provider;
    }
  }
}

function githubInstallUrl(state: string): string | null {
  const config = readGithubAppConfig();
  if (!config.enabled) return null;
  const base = config.webUrl.replace(/\/+$/, '');
  return `${base}/apps/${encodeURIComponent(config.slug)}/installations/new?${new URLSearchParams({ state })}`;
}

const gateway: GitProviderGateway = {
  provider: getGitProvider,
  installUrl(provider, state) {
    switch (provider) {
      case 'github':
        return githubInstallUrl(state);
    }
  },
};

const log = createLogger('git-providers');
const connectionRepository = new GitConnectionRepository();
const gitRepositoryRepository = new GitRepositoryRepository();

const toServiceRef = (service: Awaited<ReturnType<typeof codeReportService.getById>>) => ({
  id: service.id,
  projectId: service.projectId,
  slug: service.slug,
  name: service.name,
  source: service.source,
  tools: service.tools,
  analysisSettings: service.analysisSettings,
});

const serviceGateway: ServiceGateway = {
  async find(id) {
    try {
      return toServiceRef(await codeReportService.getById(id));
    } catch {
      return null;
    }
  },
  async listByProject(projectId) {
    return (await codeReportService.listByProject(projectId)).map(toServiceRef);
  },
  normalizeSlug: (value) => codeReportService.normalizeSlug(value),
  async slugTaken(slug) {
    return (await codeReportService.findBySlugGlobal(slug)) !== null;
  },
  async create(input) {
    const service = await codeReportService.createService({
      projectId: input.projectId,
      name: input.name,
      slug: input.slug,
      description: input.description,
      source: input.source,
      tools: input.tools,
    });
    return { id: service.id, slug: service.slug };
  },
  async setSource(id, source) {
    await codeReportService.setSource(id, source);
  },
  async delete(id) {
    await codeReportService.deleteService(id);
  },
};

const serviceAnalysisGateway: ServiceAnalysisGateway = {
  find: (id) => serviceGateway.find(id),
  async updateAnalysis(id, input) {
    await codeReportService.setAnalysisSettings(id, input);
  },
};

export const analysisSettingsService = new AnalysisSettingsService(
  new GitProviderSettingsRepository(),
  serviceAnalysisGateway,
);

const projectGateway: ProjectGateway = {
  async find(id) {
    try {
      const project = await projectService.getProject(id);
      return {
        id: project.id,
        name: project.name,
        slug: project.slug ?? '',
        organizationId: project.organization?.id ?? null,
      };
    } catch {
      return null;
    }
  },
};

export const gitRepositoryService = new GitRepositoryService(
  connectionRepository,
  gitRepositoryRepository,
  gateway,
  serviceGateway,
  projectGateway,
  { events: eventBus },
);

const analysisRecords: AnalysisRecordsGateway = {
  createQueued: (items) => codeReportAnalysisService.createQueued(items),
  markQueued: (ids, changes) => codeReportAnalysisService.markQueued(ids, changes),
  markInProgress: (ids) => codeReportAnalysisService.markInProgress(ids),
  failMany: (ids, error) => codeReportAnalysisService.failMany(ids, error),
  saveResult: async (analysisId, input) => {
    await codeReportAnalysisService.saveJobResult(analysisId, {
      result: input.result,
      gitInfo: input.commit ? { commit: input.commit } : undefined,
    });
  },
  setCommit: (ids, commit) => codeReportAnalysisService.setCommit(ids, commit),
  deleteMany: (ids) => codeReportAnalysisService.deleteMany(ids),
  failInterrupted: () => codeReportAnalysisService.failInterruptedJobAnalyses(QUEUE_TRIGGERS),
};

const analysisWorkersConfig = readAnalysisWorkersConfig();
const queueSlot = getAnalysisQueueSlot(analysisWorkersConfig);

/** The analysis queue of this process and the analyses it owns (ADR 0007). */
export const analysisJobService = new AnalysisJobService(
  queueSlot.queue,
  analysisRecords,
  gitRepositoryRepository,
  () => analysisWorkersConfig.enabled,
  eventBus,
);
queueSlot.onReaped = (outcomes) => analysisJobService.handleReaped(outcomes);
queueSlot.sweep = () => analysisJobService.reapExpired();

/** `false` when `ANALYSIS_WORKERS_ENABLED=false`: nothing is queued and the UI says so. */
export function analysisWorkersEnabled(): boolean {
  return analysisJobService.isEnabled();
}

export const onRepositoryAssigned = repositoryAssignedHandler(
  analysisJobService,
  serviceGateway,
  analysisSettingsService,
);

export const repositoryAssignmentService = new RepositoryAssignmentService(
  connectionRepository,
  gitRepositoryRepository,
  serviceGateway,
  projectGateway,
  onRepositoryAssigned,
  async (organizationId) =>
    (await analysisSettingsService.getOrganizationDefaults(organizationId)).tools,
  eventBus,
);

/** What `/api/internal/analysis-jobs/**` runs on (ADR 0007, docs/analysis-workers.md). */
export const analysisWorkerService = new AnalysisWorkerService(
  analysisJobService,
  analysisRecords,
  gitRepositoryRepository,
  connectionRepository,
  getGitProvider,
  (provider) => {
    const config = provider === 'github' ? readGithubAppConfig() : null;
    return config?.enabled ? config.webUrl : 'https://github.com';
  },
);

export const gitConnectionService = new GitConnectionService(connectionRepository, gateway, {
  secret: () => passwordService.ensureEncryptionKey(),
  onRemoved: (connection) => gitRepositoryService.connectionRemoved(connection),
  events: eventBus,
});

export const onPushAccepted = pushAcceptedHandler(analysisJobService);

export const pushAnalysisService = new PushAnalysisService(
  gitRepositoryRepository,
  serviceGateway,
  analysisSettingsService,
  onPushAccepted,
);

/** Webhook events: the catalog follows repositories; an accepted push is queued for analysis. */
export const gitWebhookService = new GitWebhookService(
  connectionRepository,
  gitRepositoryService.eventHandlers({
    push: async (connection, event) => {
      await pushAnalysisService.handle(connection, event);
    },
  }),
  eventBus,
);

/** "Analyze now" of the service detail: default branch, one request per service and minute. */
export const manualAnalysisService = new ManualAnalysisService(
  analysisJobService,
  serviceGateway,
  projectGateway,
  gitRepositoryRepository,
  analysisSettingsService,
);

const SUBSCRIBED_KEY = Symbol.for('gitops.git-providers.subscribed');
type GlobalWithFlag = typeof globalThis & { [SUBSCRIBED_KEY]?: boolean };

/**
 * Once per process (HMR-safe), called from `hooks.server.ts`: a deleted service or project
 * releases its repositories back to the catalog, and analyses a restart left open are marked
 * `interrupted`.
 */
export function registerGitProviders(): void {
  const scope = globalThis as GlobalWithFlag;
  if (scope[SUBSCRIBED_KEY]) return;
  scope[SUBSCRIBED_KEY] = true;
  analysisJobService
    .recoverInterrupted()
    .catch((error) => log.error({ err: error }, '[git-providers] recovering analyses failed'));
  eventBus.subscribe('code_report.service.deleted', (event) =>
    gitRepositoryService.serviceDeleted(event.payload.serviceId),
  );
  eventBus.subscribe('project.deleted', (event) =>
    gitRepositoryService.projectDeleted(event.payload.projectId),
  );
}

/** Link to manage the installation of a connection on its provider; null when not configured. */
export function gitConnectionManageUrl(
  connection: Pick<GitConnectionRow, 'provider' | 'accountType' | 'accountLogin' | 'externalId'>,
): string | null {
  switch (connection.provider) {
    case 'github': {
      const config = readGithubAppConfig();
      return config.enabled ? installationManageUrl(config.webUrl, connection) : null;
    }
  }
}
