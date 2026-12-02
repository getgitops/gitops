import { OPERATORS, enumOptions, eventText, fieldLabel } from './fields';
import type { EventDefinitions } from './types';
import { organizationPath, projectPath } from './links';

export const GIT_PROVIDERS = ['github'] as const;
export const GIT_CONNECTION_REMOVED_REASONS = ['user', 'provider'] as const;
export const GIT_REPOSITORY_DISCONNECTED_REASONS = [
  'connection_removed',
  'unavailable',
  'deleted',
  'transferred',
] as const;

const READ_CONNECTIONS = 'organization:integrations:read';
const READ_REPOSITORIES = 'project:codereport:repositories:read';

const CONNECTION_CREATED = 'git_provider.connection.created';
const CONNECTION_REMOVED = 'git_provider.connection.removed';
const CONNECTION_SUSPENDED = 'git_provider.connection.suspended';
const CONNECTION_SYNC_FAILED = 'git_provider.connection.sync_failed';
const REPOSITORY_ASSIGNED = 'git_provider.repository.assigned';
const REPOSITORY_UNASSIGNED = 'git_provider.repository.unassigned';
const REPOSITORY_DISCONNECTED = 'git_provider.repository.disconnected';

type ConnectionEvent =
  | typeof CONNECTION_CREATED
  | typeof CONNECTION_REMOVED
  | typeof CONNECTION_SUSPENDED
  | typeof CONNECTION_SYNC_FAILED;

type RepositoryEvent =
  typeof REPOSITORY_ASSIGNED | typeof REPOSITORY_UNASSIGNED | typeof REPOSITORY_DISCONNECTED;

function providerField(type: ConnectionEvent | RepositoryEvent) {
  return {
    key: 'provider',
    label: fieldLabel(type, 'provider'),
    type: 'enum',
    options: enumOptions('gitProvider', GIT_PROVIDERS),
    operators: OPERATORS.enum,
  } as const;
}

function connectionFields<K extends ConnectionEvent>(type: K) {
  return [
    {
      key: 'name',
      label: fieldLabel(type, 'name'),
      type: 'string',
      operators: OPERATORS.string,
    },
    {
      key: 'accountLogin',
      label: fieldLabel(type, 'accountLogin'),
      type: 'string',
      operators: OPERATORS.string,
    },
    providerField(type),
  ] as const;
}

function repositoryFields<K extends RepositoryEvent>(type: K) {
  return [
    {
      key: 'fullName',
      label: fieldLabel(type, 'fullName'),
      type: 'string',
      operators: OPERATORS.string,
    },
    providerField(type),
  ] as const;
}

/**
 * Connection events happen in the organization. Repository events are declared with `project`
 * scope: the event carries the project the repository belongs to when there is one, so project
 * alerts match it, and organization alerts match every project (and the ones without project).
 */
export const gitProvidersEvents: EventDefinitions<ConnectionEvent | RepositoryEvent> = {
  [CONNECTION_CREATED]: {
    link: (context) => organizationPath(context, '/settings/integrations'),
    ...eventText(CONNECTION_CREATED),
    module: 'git_providers',
    scope: 'organization',
    readPermission: READ_CONNECTIONS,
    alertable: false,
    fields: connectionFields(CONNECTION_CREATED),
  },
  [CONNECTION_REMOVED]: {
    link: (context) => organizationPath(context, '/settings/integrations'),
    ...eventText(CONNECTION_REMOVED),
    module: 'git_providers',
    scope: 'organization',
    readPermission: READ_CONNECTIONS,
    alertable: true,
    fields: [
      ...connectionFields(CONNECTION_REMOVED),
      {
        key: 'reason',
        label: fieldLabel(CONNECTION_REMOVED, 'reason'),
        type: 'enum',
        options: enumOptions('gitConnectionRemovedReason', GIT_CONNECTION_REMOVED_REASONS),
        operators: OPERATORS.enum,
      },
    ],
  },
  [CONNECTION_SUSPENDED]: {
    link: (context) => organizationPath(context, '/settings/integrations'),
    ...eventText(CONNECTION_SUSPENDED),
    module: 'git_providers',
    scope: 'organization',
    readPermission: READ_CONNECTIONS,
    alertable: true,
    fields: connectionFields(CONNECTION_SUSPENDED),
  },
  [CONNECTION_SYNC_FAILED]: {
    link: (context) => organizationPath(context, '/settings/integrations'),
    ...eventText(CONNECTION_SYNC_FAILED),
    module: 'git_providers',
    scope: 'organization',
    readPermission: READ_CONNECTIONS,
    alertable: true,
    fields: [
      ...connectionFields(CONNECTION_SYNC_FAILED),
      {
        key: 'error',
        label: fieldLabel(CONNECTION_SYNC_FAILED, 'error'),
        type: 'string',
        operators: OPERATORS.string,
      },
    ],
  },
  [REPOSITORY_ASSIGNED]: {
    link: (context) => projectPath(context, '/code-report/services'),
    ...eventText(REPOSITORY_ASSIGNED),
    module: 'git_providers',
    scope: 'project',
    readPermission: READ_REPOSITORIES,
    alertable: false,
    fields: repositoryFields(REPOSITORY_ASSIGNED),
  },
  [REPOSITORY_UNASSIGNED]: {
    link: (context) => projectPath(context, '/code-report/services'),
    ...eventText(REPOSITORY_UNASSIGNED),
    module: 'git_providers',
    scope: 'project',
    readPermission: READ_REPOSITORIES,
    alertable: false,
    fields: repositoryFields(REPOSITORY_UNASSIGNED),
  },
  [REPOSITORY_DISCONNECTED]: {
    link: (context) => projectPath(context, '/code-report/services'),
    ...eventText(REPOSITORY_DISCONNECTED),
    module: 'git_providers',
    scope: 'project',
    readPermission: READ_REPOSITORIES,
    alertable: true,
    fields: [
      ...repositoryFields(REPOSITORY_DISCONNECTED),
      {
        key: 'reason',
        label: fieldLabel(REPOSITORY_DISCONNECTED, 'reason'),
        type: 'enum',
        options: enumOptions(
          'gitRepositoryDisconnectedReason',
          GIT_REPOSITORY_DISCONNECTED_REASONS,
        ),
        operators: OPERATORS.enum,
      },
    ],
  },
};
