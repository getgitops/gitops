import type { EventBus } from '#lib/server/events';
import type {
  GitProviderConnectionPayload,
  GitProviderRepositoryPayload,
} from '#lib/events/domain-events';
import type { GitConnectionRow } from '../domain/git-connection.domain';
import type { GitRepositoryRow } from '../domain/git-repository.domain';

/** What the services of this module need from the bus. */
export type GitProviderEventPublisher = Pick<EventBus, 'publish'>;

/** Ids, names and the account login: no installation id, token or URL. */
export function connectionPayload(
  connection: Pick<GitConnectionRow, 'id' | 'name' | 'provider' | 'accountLogin'>,
): GitProviderConnectionPayload {
  return {
    connectionId: connection.id,
    name: connection.name,
    provider: connection.provider,
    accountLogin: connection.accountLogin,
  };
}

export function repositoryPayload(
  repository: Pick<
    GitRepositoryRow,
    'id' | 'connectionId' | 'provider' | 'fullName' | 'name' | 'projectId' | 'serviceId'
  >,
): GitProviderRepositoryPayload {
  return {
    repositoryId: repository.id,
    connectionId: repository.connectionId,
    provider: repository.provider,
    fullName: repository.fullName,
    name: repository.name,
    projectId: repository.projectId,
    serviceId: repository.serviceId,
  };
}
