/**
 * Provider-neutral events a Git provider's webhook can produce (docs/adr/0007-repo-discovery.md).
 * Each provider's adapter maps its own payloads to these; anything it does not map is ignored.
 * Only identifiers and short metadata travel here, never a whole payload.
 */

export type ProviderRepositoryRef = {
  externalId: string;
  fullName: string;
};

export const INSTALLATION_ACTIONS = [
  'created',
  'deleted',
  'suspended',
  'unsuspended',
  'permissions_accepted',
] as const;
export type InstallationAction = (typeof INSTALLATION_ACTIONS)[number];

export const REPOSITORY_ACTIONS = [
  'renamed',
  'archived',
  'unarchived',
  'deleted',
  'transferred',
  'privatized',
  'publicized',
] as const;
export type RepositoryAction = (typeof REPOSITORY_ACTIONS)[number];

export type InstallationEvent = {
  type: 'installation';
  installationExternalId: string;
  action: InstallationAction;
};

export type RepositoriesChangedEvent = {
  type: 'repositories_changed';
  installationExternalId: string;
  added: ProviderRepositoryRef[];
  removed: ProviderRepositoryRef[];
};

export type RepositoryChangedEvent = {
  type: 'repository';
  installationExternalId: string;
  action: RepositoryAction;
  repository: {
    externalId: string;
    fullName: string;
    defaultBranch: string;
    archived: boolean;
    private: boolean;
  };
};

export type PushEvent = {
  type: 'push';
  installationExternalId: string;
  repository: { externalId: string; fullName: string; defaultBranch: string };
  /** full ref, always `refs/heads/<branch>` */
  ref: string;
  branch: string;
  /** commit the branch points to after the push */
  sha: string;
  /** commit it pointed to before */
  before: string;
  pusher: string;
  headCommit: { message: string; timestamp: string } | null;
};

export type GitProviderEvent =
  InstallationEvent | RepositoriesChangedEvent | RepositoryChangedEvent | PushEvent;

/** Public route that receives GitHub's webhooks; authenticated by its signature, not a session. */
export const GITHUB_WEBHOOK_PATH = '/api/integrations/github/webhook';
