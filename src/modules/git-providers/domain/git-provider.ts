/** Provider-neutral Git provider model. GitHub today; Bitbucket and GitLab join the union later. */
export type GitProviderId = 'github';

export interface ProviderAccount {
  externalId: string;
  login: string;
  type: 'organization' | 'user';
  repositorySelection: 'all' | 'selected';
}

export interface ProviderRepository {
  /** the provider's stable id, never the name (repositories get renamed) */
  externalId: string;
  fullName: string;
  name: string;
  owner: string;
  defaultBranch: string;
  private: boolean;
  archived: boolean;
  htmlUrl: string;
}

export interface CloneCredentials {
  username: string;
  password: string;
  expiresAt: string;
  cloneUrl: string;
}

export type GitProviderErrorCode =
  | 'not_configured'
  | 'installation_not_found'
  | 'unauthorized'
  | 'forbidden'
  | 'rate_limited'
  | 'not_found'
  | 'provider_error'
  | 'network_error';

/** Failure talking to a provider. `code` is safe to store and show; the provider message goes to `cause`. */
export class GitProviderError extends Error {
  constructor(
    readonly code: GitProviderErrorCode,
    options?: { cause?: unknown },
  ) {
    super(code, options);
    this.name = 'GitProviderError';
  }
}

export interface GitProvider {
  getInstallation(externalId: string): Promise<ProviderAccount>;
  /** Every repository the installation can access (all pages). */
  listRepositories(installationExternalId: string): Promise<ProviderRepository[]>;
  /** Short-lived credentials limited to one repository and read-only contents. */
  cloneCredentials(
    installationExternalId: string,
    repositoryExternalId: string,
  ): Promise<CloneCredentials>;
  /**
   * Whether the user who completed the OAuth step can see the installation. The user token is
   * discarded: it is neither returned nor cached.
   */
  userCanAccessInstallation(oauthCode: string, installationExternalId: string): Promise<boolean>;
}
