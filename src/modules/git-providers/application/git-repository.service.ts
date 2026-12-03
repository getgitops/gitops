import { createLogger } from '#lib/server/logger';
import { publishAfterWrite } from '#lib/server/events';
import type { GitProviderRepositoryDisconnectedPayload } from '#lib/events/domain-events';
import type { GitConnectionDomain } from '../domain/git-connection.domain';
import type { RepositoriesChangedEvent, RepositoryChangedEvent } from '../domain/git-events';
import { GitProviderError, type ProviderRepository } from '../domain/git-provider';
import {
  GitRepositoryError,
  type CatalogEntry,
  type CatalogFilter,
  type GitRepositoryRow,
  type OrganizationSyncResult,
  type SyncSummary,
} from '../domain/git-repository.domain';
import type { GitConnectionRepositoryPort } from '../infrastructure/repositories/git-connection.repository';
import type {
  GitRepositoryChanges,
  GitRepositoryRepositoryPort,
} from '../infrastructure/repositories/git-repository.repository';
import type { GitEventHandlers } from './git-webhook.service';
import type { GitProviderGateway } from './git-connection.service';
import type { ProjectGateway, ServiceGateway } from './ports';
import {
  connectionPayload,
  repositoryPayload,
  type GitProviderEventPublisher,
} from './provider-events';

const log = createLogger('git-repositories');

export type GitRepositoryServiceOptions = {
  now?: () => number;
  generateId?: () => string;
  /** `git_provider.connection.sync_failed` and `git_provider.repository.disconnected` */
  events?: GitProviderEventPublisher;
};

/**
 * The repository catalog of an organization: reconciles what each connection can access
 * (`syncConnection`), lists it and reacts to webhook events (docs/adr/0007-repo-discovery.md).
 */
export class GitRepositoryService {
  private readonly now: () => number;
  private readonly generateId: () => string;
  /** syncs in flight, so two requests for the same connection share one provider call */
  private readonly syncing = new Map<string, Promise<SyncSummary>>();

  constructor(
    private readonly connections: GitConnectionRepositoryPort,
    private readonly repositories: GitRepositoryRepositoryPort,
    private readonly gateway: GitProviderGateway,
    private readonly services: Pick<ServiceGateway, 'find'>,
    private readonly projects: ProjectGateway,
    options: GitRepositoryServiceOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.generateId = options.generateId ?? (() => crypto.randomUUID());
    this.events = options.events;
  }

  private readonly events?: GitProviderEventPublisher;

  /**
   * Reconciles the connection's repositories with what its provider says: new ones are
   * `available`, known ones are refreshed, the ones that no longer come are `disconnected`
   * (their project and service are kept) and the ones that come back are `assigned` again when
   * their service still exists. Only rows that change are written.
   */
  syncConnection(connectionId: string): Promise<SyncSummary> {
    const running = this.syncing.get(connectionId);
    if (running) return running;
    const promise = this.runSync(connectionId).finally(() => {
      this.syncing.delete(connectionId);
    });
    this.syncing.set(connectionId, promise);
    return promise;
  }

  /** Syncs every active connection of the organization in series; one failing never stops the rest. */
  async syncOrganization(organizationId: string): Promise<OrganizationSyncResult[]> {
    const connections = await this.connections.listByOrganization(organizationId);
    const results: OrganizationSyncResult[] = [];
    for (const connection of connections) {
      if (connection.status !== 'active') continue;
      try {
        const summary = await this.syncConnection(connection.id);
        results.push({ connectionId: connection.id, error: null, summary });
      } catch (error) {
        results.push({ connectionId: connection.id, error: errorCode(error), summary: null });
      }
    }
    return results;
  }

  /** Catalog of the organization with each row's connection name and, if assigned, its project. */
  async listCatalog(organizationId: string, filter: CatalogFilter = {}): Promise<CatalogEntry[]> {
    const [connections, rows] = await Promise.all([
      this.connections.listByOrganization(organizationId),
      this.repositories.listByOrganization(organizationId),
    ]);
    const names = new Map(connections.map((connection) => [connection.id, connection.name]));
    const search = filter.search?.trim().toLowerCase();

    const entries: CatalogEntry[] = [];
    const projects = new Map<string, CatalogEntry['project']>();
    for (const row of rows) {
      if (filter.status && row.status !== filter.status) continue;
      if (filter.connectionId && row.connectionId !== filter.connectionId) continue;
      if (search && !row.fullName.toLowerCase().includes(search)) continue;

      let project: CatalogEntry['project'] = null;
      if (row.projectId && row.status !== 'available') {
        if (!projects.has(row.projectId)) {
          const found = await this.projects.find(row.projectId).catch(() => null);
          projects.set(
            row.projectId,
            found ? { id: found.id, name: found.name, slug: found.slug } : null,
          );
        }
        project = projects.get(row.projectId) ?? null;
      }
      entries.push({ ...row, connectionName: names.get(row.connectionId) ?? '', project });
    }
    return entries.sort((a, b) => a.fullName.localeCompare(b.fullName));
  }

  /** The service was deleted: its repository is released (a disconnected one stays disconnected). */
  async serviceDeleted(serviceId: string): Promise<void> {
    const row = await this.repositories.findByServiceId(serviceId);
    if (row) await this.release(row);
  }

  /** The project was deleted: all its repositories are released. */
  async projectDeleted(projectId: string): Promise<void> {
    for (const row of await this.repositories.listByProjectId(projectId)) {
      await this.release(row);
    }
  }

  private release(row: GitRepositoryRow) {
    return this.repositories.update(row.id, {
      status: row.status === 'disconnected' ? 'disconnected' : 'available',
      projectId: null,
      serviceId: null,
    });
  }

  /** Repositories assigned to a project (also the disconnected ones that keep their service). */
  async listByProject(organizationId: string, projectId: string): Promise<GitRepositoryRow[]> {
    const rows = await this.repositories.listByOrganization(organizationId);
    return rows.filter((row) => row.projectId === projectId && row.serviceId);
  }

  /** The repository behind a service, if it was created from one. */
  findByService(serviceId: string): Promise<GitRepositoryRow | null> {
    return this.repositories.findByServiceId(serviceId);
  }

  /** Counts of repositories per connection (every status), for the connection cards. */
  async countByConnection(organizationId: string): Promise<Record<string, number>> {
    const rows = await this.repositories.listByOrganization(organizationId);
    const counts: Record<string, number> = {};
    for (const row of rows) {
      if (row.status === 'disconnected') continue;
      counts[row.connectionId] = (counts[row.connectionId] ?? 0) + 1;
    }
    return counts;
  }

  /** The connection was removed (or its installation deleted): every repository is disconnected. */
  async connectionRemoved(connection: Pick<GitConnectionDomain, 'id'>): Promise<void> {
    const rows = await this.repositories.listByConnection(connection.id);
    for (const row of rows) {
      if (row.status !== 'disconnected') {
        await this.repositories.update(row.id, { status: 'disconnected' });
        await this.publishDisconnected(row, 'connection_removed');
      }
    }
  }

  /**
   * One event per repository that was assigned to a project (its owners need to know), never for
   * `available` ones nobody uses: the number of events is bounded by what people assigned, not by
   * the size of the installation. A removed connection also publishes its own single event.
   */
  private async publishDisconnected(
    row: GitRepositoryRow,
    reason: GitProviderRepositoryDisconnectedPayload['reason'],
  ) {
    if (row.status !== 'assigned' || !row.projectId) return;
    await publishAfterWrite(
      this.events,
      log,
      'git_provider.repository.disconnected',
      { ...repositoryPayload(row), reason },
      { organizationId: row.organizationId, projectId: row.projectId },
    );
  }

  /** Saves the short error code on the connection and, when it is a new one, publishes it. */
  private async recordSyncFailure(connection: GitConnectionDomain, code: string) {
    await this.connections.update(connection.id, { lastError: code });
    // a failing connection is retried by every page load and webhook: tell once per code
    if (connection.lastError === code) return;
    await publishAfterWrite(
      this.events,
      log,
      'git_provider.connection.sync_failed',
      { ...connectionPayload(connection), error: code },
      { organizationId: connection.organizationId },
    );
  }

  /** Webhook handlers backed by the catalog; `push` stays with `fallback` until the queue (#158). */
  eventHandlers(fallback: Pick<GitEventHandlers, 'push'>): GitEventHandlers {
    return {
      repositoriesChanged: async (
        connection: GitConnectionDomain,
        _event: RepositoriesChangedEvent,
      ) => {
        // a full reconcile is simpler and more robust than applying the added/removed lists
        await this.syncConnection(connection.id);
      },
      repositoryChanged: (connection: GitConnectionDomain, event: RepositoryChangedEvent) =>
        this.applyRepositoryEvent(connection, event),
      push: (connection, event) => fallback.push(connection, event),
      connectionRemoved: (connection: GitConnectionDomain) => this.connectionRemoved(connection),
    };
  }

  /** Updates one catalog row from a `repository` event; unknown repositories wait for the next sync. */
  async applyRepositoryEvent(
    connection: Pick<GitConnectionDomain, 'id'>,
    event: RepositoryChangedEvent,
  ): Promise<void> {
    const rows = await this.repositories.listByConnection(connection.id);
    const row = rows.find((candidate) => candidate.externalId === event.repository.externalId);
    if (!row) {
      log.debug(
        { connectionId: connection.id, action: event.action },
        '[git-repositories] event for a repository not in the catalog, ignored',
      );
      return;
    }

    const changes: GitRepositoryChanges = {};
    let disconnectedReason: GitProviderRepositoryDisconnectedPayload['reason'] | null = null;
    switch (event.action) {
      case 'renamed': {
        const fullName = event.repository.fullName;
        const { owner, name } = splitFullName(fullName);
        changes.fullName = fullName;
        changes.name = name;
        changes.owner = owner;
        if (row.htmlUrl.endsWith(row.fullName)) {
          changes.htmlUrl = `${row.htmlUrl.slice(0, -row.fullName.length)}${fullName}`;
        }
        if (event.repository.defaultBranch) changes.defaultBranch = event.repository.defaultBranch;
        break;
      }
      case 'archived':
        changes.archived = true;
        break;
      case 'unarchived':
        changes.archived = false;
        break;
      case 'privatized':
        changes.private = true;
        break;
      case 'publicized':
        changes.private = false;
        break;
      case 'deleted':
      case 'transferred':
        changes.status = 'disconnected';
        disconnectedReason = event.action;
        break;
    }
    const changed = Object.fromEntries(
      Object.entries(changes).filter(
        ([key, value]) => row[key as keyof GitRepositoryRow] !== value,
      ),
    );
    if (Object.keys(changed).length === 0) return;
    await this.repositories.update(row.id, changed);
    if (disconnectedReason && changed.status === 'disconnected') {
      await this.publishDisconnected(row, disconnectedReason);
    }
  }

  private async runSync(connectionId: string): Promise<SyncSummary> {
    const connection = await this.connections.findById(connectionId);
    if (!connection) throw new GitRepositoryError('not_found');
    if (connection.status === 'removed') throw new GitRepositoryError('connection_removed');
    if (connection.status === 'suspended') {
      await this.recordSyncFailure(connection, 'connection_suspended');
      throw new GitRepositoryError('connection_suspended');
    }

    const provider = this.gateway.provider(connection.provider);
    if (!provider) {
      await this.recordSyncFailure(connection, 'not_configured');
      throw new GitRepositoryError('not_configured');
    }

    let remote: ProviderRepository[];
    try {
      remote = await provider.listRepositories(connection.externalId);
    } catch (error) {
      const code = errorCode(error);
      await this.recordSyncFailure(connection, code);
      log.warn(
        { connectionId: connection.id, code },
        '[git-repositories] could not list the repositories of a connection',
      );
      throw error;
    }

    const summary = await this.reconcile(connection, remote);
    await this.connections.update(connection.id, {
      lastSyncedAt: new Date(this.now()).toISOString(),
      lastError: null,
    });
    return summary;
  }

  private async reconcile(
    connection: GitConnectionDomain,
    remote: ProviderRepository[],
  ): Promise<SyncSummary> {
    const at = new Date(this.now()).toISOString();
    const known = new Map(
      (await this.repositories.listByConnection(connection.id)).map((row) => [row.externalId, row]),
    );
    const seen = new Set<string>();
    const summary: SyncSummary = { added: 0, updated: 0, disconnected: 0, total: 0 };
    // new repositories go in ONE write at the end, not one per repository
    const created: Parameters<GitRepositoryRepositoryPort['createMany']>[0] = [];

    for (const repo of remote) {
      if (seen.has(repo.externalId)) continue;
      seen.add(repo.externalId);
      summary.total += 1;
      const current = known.get(repo.externalId);

      if (!current) {
        created.push({
          id: this.generateId(),
          organizationId: connection.organizationId,
          connectionId: connection.id,
          provider: connection.provider,
          externalId: repo.externalId,
          fullName: repo.fullName,
          name: repo.name,
          owner: repo.owner,
          defaultBranch: repo.defaultBranch,
          private: repo.private,
          archived: repo.archived,
          htmlUrl: repo.htmlUrl,
          status: 'available',
          projectId: null,
          serviceId: null,
          lastSyncedAt: at,
          createdAt: at,
          updatedAt: at,
        });
        summary.added += 1;
        continue;
      }

      const changes: GitRepositoryChanges = {};
      if (current.fullName !== repo.fullName) changes.fullName = repo.fullName;
      if (current.name !== repo.name) changes.name = repo.name;
      if (current.owner !== repo.owner) changes.owner = repo.owner;
      if (current.defaultBranch !== repo.defaultBranch) changes.defaultBranch = repo.defaultBranch;
      if (current.private !== repo.private) changes.private = repo.private;
      if (current.archived !== repo.archived) changes.archived = repo.archived;
      if (current.htmlUrl !== repo.htmlUrl) changes.htmlUrl = repo.htmlUrl;

      if (current.status === 'disconnected') {
        // back: assigned again when its service survived, available otherwise
        const service = current.serviceId ? await this.services.find(current.serviceId) : null;
        if (service) {
          changes.status = 'assigned';
        } else {
          changes.status = 'available';
          if (current.projectId) changes.projectId = null;
          if (current.serviceId) changes.serviceId = null;
        }
      }

      // `lastSyncedAt` of a row only moves with a change; the connection keeps the sync time
      if (Object.keys(changes).length > 0) {
        await this.repositories.update(current.id, { ...changes, lastSyncedAt: at });
        summary.updated += 1;
      }
    }

    await this.repositories.createMany(created);

    for (const [externalId, row] of known) {
      if (seen.has(externalId) || row.status === 'disconnected') continue;
      await this.repositories.update(row.id, { status: 'disconnected', lastSyncedAt: at });
      summary.disconnected += 1;
      await this.publishDisconnected(row, 'unavailable');
    }
    return summary;
  }
}

/** The short code of a failure; unknown errors are `provider_error`, never their message. */
export function errorCode(error: unknown): string {
  if (error instanceof GitProviderError || error instanceof GitRepositoryError) return error.code;
  return 'provider_error';
}

function splitFullName(fullName: string): { owner: string; name: string } {
  const slash = fullName.indexOf('/');
  return slash < 0
    ? { owner: '', name: fullName }
    : { owner: fullName.slice(0, slash), name: fullName.slice(slash + 1) };
}
