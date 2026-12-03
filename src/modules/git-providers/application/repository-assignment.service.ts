import type { GitProviderId } from '../domain/git-provider';
import { createLogger } from '#lib/server/logger';
import { publishAfterWrite } from '#lib/server/events';
import { GitRepositoryError, type GitRepositoryRow } from '../domain/git-repository.domain';
import { findServiceForRepository, repositorySlug } from '../domain/service-match';
import type { GitConnectionRepositoryPort } from '../infrastructure/repositories/git-connection.repository';
import type { GitRepositoryRepositoryPort } from '../infrastructure/repositories/git-repository.repository';
import type { ProjectGateway, ProjectRef, ServiceGateway } from './ports';
import { repositoryPayload, type GitProviderEventPublisher } from './provider-events';

const log = createLogger('git-repositories');

/** What `onAssigned` receives after each successful assignment (the analysis queue plugs in here). */
export type RepositoryAssignment = {
  organizationId: string;
  projectId: string;
  serviceId: string;
  repositoryId: string;
  connectionId: string;
  provider: GitProviderId;
  defaultBranch: string;
};

export type AssignInput = {
  projectId: string;
  repositoryIds: string[];
  actorUserId: string;
  /** link the (single) repository to this existing service of the project instead of creating one */
  serviceId?: string;
};

/** A repository linked to a service that already existed (it had no `source`). */
export type LinkedService = {
  repositoryId: string;
  serviceId: string;
  slug: string;
  name: string;
  /** the initial analysis was queued (false: workers off, automatic analysis off, queue full…) */
  analysisQueued: boolean;
};

export type AssignResult = {
  /** repositories for which a new service was created */
  created: {
    repositoryId: string;
    serviceId: string;
    slug: string;
    slugAdjusted: boolean;
    /** the initial analysis was queued (false: workers off, automatic analysis off, queue full…) */
    analysisQueued: boolean;
  }[];
  /**
   * Repositories linked to an existing service of the project without `source` whose slug (or
   * name) matches the repository's: no duplicate service is created for them.
   */
  linked: LinkedService[];
  failed: { repositoryId: string; code: string }[];
};

type Done = {
  repository: GitRepositoryRow;
  service: { serviceId: string; slug: string; name: string; slugAdjusted: boolean };
  kind: 'created' | 'linked';
};

const MAX_SLUG_ATTEMPTS = 1000;

/** Assigns catalog repositories to projects: one Code Report service per repository (ADR 0007). */
export class RepositoryAssignmentService {
  /** assignments run one at a time, so two requests can neither take one repository nor one slug */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly connections: GitConnectionRepositoryPort,
    private readonly repositories: GitRepositoryRepositoryPort,
    private readonly services: ServiceGateway,
    private readonly projects: ProjectGateway,
    /** called after each successful assignment; `index.ts` queues the initial analysis */
    private readonly onAssigned: (
      assignment: RepositoryAssignment,
    ) => void | boolean | Promise<void | boolean> = () => {},
    /** the organization's default tools, copied into each service created from a repository */
    private readonly defaultTools?: (organizationId: string) => Promise<string[]>,
    /** `git_provider.repository.assigned` / `.unassigned`, published after the catalog row is written */
    private readonly events?: GitProviderEventPublisher,
  ) {}

  /** `available`, non-archived repositories of the active connections of the project's organization. */
  async listAvailableForProject(
    organizationId: string,
    projectId: string,
  ): Promise<GitRepositoryRow[]> {
    const project = await this.projects.find(projectId);
    if (!project || project.organizationId !== organizationId) return [];
    const [connections, rows] = await Promise.all([
      this.connections.listByOrganization(organizationId),
      this.repositories.listByOrganization(organizationId),
    ]);
    const active = new Set(
      connections.filter((connection) => connection.status === 'active').map((c) => c.id),
    );
    return rows
      .filter((row) => row.status === 'available' && !row.archived && active.has(row.connectionId))
      .sort((a, b) => a.fullName.localeCompare(b.fullName));
  }

  assignToProject(input: AssignInput): Promise<AssignResult> {
    return this.exclusive(() => this.assign(input));
  }

  /**
   * Connects a service created from the CLI (no `source`) to a repository of the catalog. Name,
   * slug and analyses of the service stay as they are; the initial analysis is queued like for a
   * new assignment. Throws a `GitRepositoryError` (`service_not_found`, `service_has_source`,
   * `not_found`, `repository_unavailable`…).
   */
  linkExistingService(
    projectId: string,
    serviceId: string,
    repositoryId: string,
    _actorUserId: string,
  ): Promise<LinkedService> {
    return this.exclusive(async () => {
      const project = await this.projects.find(projectId);
      if (!project) throw new GitRepositoryError('project_not_found');
      const service = await this.services.find(serviceId);
      if (!service || service.projectId !== project.id) {
        throw new GitRepositoryError('service_not_found');
      }
      if (service.source) throw new GitRepositoryError('service_has_source');
      const repository = await this.takeable(project, repositoryId, 'repository_unavailable');
      const done = await this.linkService(project, repository, service);
      const analysisQueued = await this.afterAssigned(project, done);
      const { serviceId: id, slug, name } = done.service;
      return { repositoryId, serviceId: id, slug, name, analysisQueued };
    });
  }

  /**
   * The repository goes back to `available` (a disconnected one stays disconnected). The service
   * is deleted with `deleteService`, otherwise it only loses its `source`.
   */
  unassign(input: {
    projectId: string;
    repositoryId: string;
    deleteService: boolean;
  }): Promise<void> {
    return this.exclusive(async () => {
      const repository = await this.repositories.findById(input.repositoryId);
      if (!repository || repository.projectId !== input.projectId) {
        throw new GitRepositoryError('not_found');
      }
      if (repository.serviceId) {
        try {
          if (input.deleteService) await this.services.delete(repository.serviceId);
          else await this.services.setSource(repository.serviceId, null);
        } catch (error) {
          // a service deleted elsewhere is exactly what we want; anything else is a real failure
          if (await this.services.find(repository.serviceId)) throw error;
        }
      }
      await this.repositories.update(repository.id, {
        status: repository.status === 'disconnected' ? 'disconnected' : 'available',
        projectId: null,
        serviceId: null,
      });
      await publishAfterWrite(
        this.events,
        log,
        'git_provider.repository.unassigned',
        { ...repositoryPayload(repository), serviceDeleted: input.deleteService },
        { organizationId: repository.organizationId, projectId: input.projectId },
      );
    });
  }

  private async assign(input: AssignInput): Promise<AssignResult> {
    const project = await this.projects.find(input.projectId);
    if (!project) throw new GitRepositoryError('project_not_found');
    const result: AssignResult = { created: [], linked: [], failed: [] };

    const ids = [...new Set(input.repositoryIds)];
    if (input.serviceId && ids.length !== 1) throw new GitRepositoryError('invalid_request');

    for (const repositoryId of ids) {
      try {
        const done = input.serviceId
          ? await this.link(project, repositoryId, input.serviceId)
          : await this.create(project, repositoryId);
        const analysisQueued = await this.afterAssigned(project, done);
        const { serviceId, slug, name, slugAdjusted } = done.service;
        if (done.kind === 'linked') {
          result.linked.push({ repositoryId, serviceId, slug, name, analysisQueued });
        } else {
          result.created.push({ repositoryId, serviceId, slug, slugAdjusted, analysisQueued });
        }
      } catch (error) {
        if (error instanceof GitRepositoryError) {
          result.failed.push({ repositoryId, code: error.code });
        } else {
          log.error(
            { err: error, repositoryId },
            '[git-repositories] assigning a repository failed',
          );
          result.failed.push({ repositoryId, code: 'service_failed' });
        }
      }
    }
    return result;
  }

  /** The repository, if it can be taken by `project` right now. */
  private async takeable(
    project: ProjectRef,
    repositoryId: string,
    unavailable: 'not_available' | 'repository_unavailable' = 'not_available',
  ): Promise<GitRepositoryRow> {
    const repository = await this.repositories.findById(repositoryId);
    // another organization's repository looks like a missing one
    if (!repository || repository.organizationId !== project.organizationId) {
      throw new GitRepositoryError('not_found');
    }
    if (repository.status !== 'available') throw new GitRepositoryError(unavailable);
    const connection = await this.connections.findById(repository.connectionId);
    if (!connection || connection.status !== 'active') {
      throw new GitRepositoryError(unavailable);
    }
    return repository;
  }

  private async create(project: ProjectRef, repositoryId: string): Promise<Done> {
    const repository = await this.takeable(project, repositoryId);
    const base = repositorySlug((value) => this.services.normalizeSlug(value), repository.name);

    // a service of this project without `source` with the repository's name: link, do not duplicate
    const match = findServiceForRepository(
      (value) => this.services.normalizeSlug(value),
      repository.name,
      await this.services.listByProject(project.id),
    );
    if (match) return this.linkService(project, repository, match);

    let slug = base;
    for (let attempt = 2; await this.services.slugTaken(slug); attempt += 1) {
      if (attempt > MAX_SLUG_ATTEMPTS) throw new GitRepositoryError('service_failed');
      slug = `${base}-${attempt}`;
    }

    const tools = await this.defaultTools?.(repository.organizationId);
    const service = await this.services.create({
      projectId: project.id,
      name: repository.name,
      slug,
      description: repository.fullName,
      source: {
        provider: repository.provider,
        connectionId: repository.connectionId,
        repositoryId: repository.id,
      },
      tools,
    });
    await this.markAssigned(repository, project, service.id);
    return {
      kind: 'created',
      repository,
      service: {
        serviceId: service.id,
        slug: service.slug,
        name: repository.name,
        slugAdjusted: service.slug !== base,
      },
    };
  }

  private async link(project: ProjectRef, repositoryId: string, serviceId: string): Promise<Done> {
    const repository = await this.takeable(project, repositoryId);
    const service = await this.services.find(serviceId);
    if (!service || service.projectId !== project.id)
      throw new GitRepositoryError('service_not_found');
    if (service.source) throw new GitRepositoryError('service_linked');
    return this.linkService(project, repository, service);
  }

  /** Writes `source` on the service and the assignment on the repository; undone if the second fails. */
  private async linkService(
    project: ProjectRef,
    repository: GitRepositoryRow,
    service: { id: string; slug: string; name: string },
  ): Promise<Done> {
    await this.services.setSource(service.id, {
      provider: repository.provider,
      connectionId: repository.connectionId,
      repositoryId: repository.id,
    });
    try {
      await this.markAssigned(repository, project, service.id);
    } catch (error) {
      await this.services.setSource(service.id, null).catch(() => undefined);
      throw error;
    }
    return {
      kind: 'linked',
      repository,
      service: {
        serviceId: service.id,
        slug: service.slug,
        name: service.name,
        slugAdjusted: false,
      },
    };
  }

  /** Publishes `repository.assigned` and asks for the initial analysis; `true` when it was queued. */
  private async afterAssigned(project: ProjectRef, done: Done): Promise<boolean> {
    await publishAfterWrite(
      this.events,
      log,
      'git_provider.repository.assigned',
      repositoryPayload({
        ...done.repository,
        projectId: project.id,
        serviceId: done.service.serviceId,
      }),
      { organizationId: done.repository.organizationId, projectId: project.id },
    );
    return this.notify(done.repository, project, done.service.serviceId);
  }

  private markAssigned(repository: GitRepositoryRow, project: ProjectRef, serviceId: string) {
    return this.repositories.update(repository.id, {
      status: 'assigned',
      projectId: project.id,
      serviceId,
    });
  }

  /** `true` when the initial analysis was queued. */
  private async notify(
    repository: GitRepositoryRow,
    project: ProjectRef,
    serviceId: string,
  ): Promise<boolean> {
    try {
      const queued = await this.onAssigned({
        organizationId: repository.organizationId,
        projectId: project.id,
        serviceId,
        repositoryId: repository.id,
        connectionId: repository.connectionId,
        provider: repository.provider,
        defaultBranch: repository.defaultBranch,
      });
      return queued === true;
    } catch (error) {
      log.error(
        { err: error, repositoryId: repository.id },
        '[git-repositories] onAssigned failed',
      );
      return false;
    }
  }

  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }
}
