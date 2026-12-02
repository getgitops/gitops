import { createLogger } from '#lib/server/logger';
import { publishAfterWrite } from '#lib/server/events';
import type { GitConnectionDomain } from '../domain/git-connection.domain';
import type {
  GitProviderEvent,
  InstallationEvent,
  PushEvent,
  RepositoriesChangedEvent,
  RepositoryChangedEvent,
} from '../domain/git-events';
import type { GitProviderId } from '../domain/git-provider';
import type { GitConnectionRepositoryPort } from '../infrastructure/repositories/git-connection.repository';
import { connectionPayload, type GitProviderEventPublisher } from './provider-events';

const log = createLogger('git-webhook');

/** What the rest of the module does with the events; the repository catalog and the queue plug in here. */
export interface GitEventHandlers {
  repositoriesChanged(
    connection: GitConnectionDomain,
    event: RepositoriesChangedEvent,
  ): Promise<void> | void;
  repositoryChanged(
    connection: GitConnectionDomain,
    event: RepositoryChangedEvent,
  ): Promise<void> | void;
  push(connection: GitConnectionDomain, event: PushEvent): Promise<void> | void;
  /** The installation was deleted on the provider: its repositories get disconnected. */
  connectionRemoved?(connection: GitConnectionDomain): Promise<void> | void;
}

/** Finds the connection an event belongs to and dispatches it; never throws for unknown installations. */
export class GitWebhookService {
  constructor(
    private readonly connections: GitConnectionRepositoryPort,
    private readonly handlers: GitEventHandlers,
    private readonly events?: GitProviderEventPublisher,
  ) {}

  async handle(provider: GitProviderId, event: GitProviderEvent): Promise<void> {
    const connection = await this.connections.findByExternalId(
      provider,
      event.installationExternalId,
    );
    if (!connection) {
      log.debug(
        { provider, type: event.type, installationId: event.installationExternalId },
        '[git-webhook] unknown installation, ignored',
      );
      return;
    }

    if (event.type === 'installation') {
      await this.handleInstallation(connection, event);
      return;
    }
    if (connection.status === 'removed') {
      log.debug(
        { provider, type: event.type, connectionId: connection.id },
        '[git-webhook] connection removed, ignored',
      );
      return;
    }

    switch (event.type) {
      case 'repositories_changed':
        await this.handlers.repositoriesChanged(connection, event);
        return;
      case 'repository':
        await this.handlers.repositoryChanged(connection, event);
        return;
      case 'push':
        await this.handlers.push(connection, event);
        return;
    }
  }

  private async handleInstallation(connection: GitConnectionDomain, event: InstallationEvent) {
    switch (event.action) {
      case 'created':
        // connections are created by the setup flow, never by the webhook
        return;
      case 'deleted':
        if (connection.status === 'removed') return;
        await this.connections.update(connection.id, { status: 'removed' });
        await this.handlers.connectionRemoved?.(connection);
        await publishAfterWrite(
          this.events,
          log,
          'git_provider.connection.removed',
          { ...connectionPayload(connection), reason: 'provider' },
          { organizationId: connection.organizationId },
        );
        return;
      case 'suspended':
        if (connection.status === 'removed') return;
        if (connection.status === 'suspended') return;
        await this.connections.update(connection.id, { status: 'suspended' });
        await publishAfterWrite(
          this.events,
          log,
          'git_provider.connection.suspended',
          connectionPayload(connection),
          { organizationId: connection.organizationId },
        );
        return;
      case 'unsuspended':
        if (connection.status === 'removed') return;
        await this.connections.update(connection.id, { status: 'active' });
        return;
      case 'permissions_accepted':
        await this.connections.update(connection.id, { lastError: null });
        return;
    }
  }
}

/** Default handlers until the catalog (#155) and the analysis queue (#158) are connected: log only. */
export const loggingEventHandlers: GitEventHandlers = {
  repositoriesChanged(connection, event) {
    log.debug(
      {
        connectionId: connection.id,
        added: event.added.length,
        removed: event.removed.length,
      },
      '[git-webhook] repositories changed',
    );
  },
  repositoryChanged(connection, event) {
    log.debug(
      {
        connectionId: connection.id,
        action: event.action,
        repositoryId: event.repository.externalId,
      },
      '[git-webhook] repository changed',
    );
  },
  push(connection, event) {
    log.debug(
      {
        connectionId: connection.id,
        repositoryId: event.repository.externalId,
        branch: event.branch,
      },
      '[git-webhook] push',
    );
  },
};
