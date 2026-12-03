import {
  GitProviderError,
  type CloneCredentials,
  type GitProvider,
  type GitProviderErrorCode,
  type ProviderAccount,
  type ProviderRepository,
} from '../domain/git-provider';

interface FakeInstallation {
  account: ProviderAccount;
  repositories: ProviderRepository[];
}

/** In-memory `GitProvider` for tests of the modules that depend on it. */
export class FakeGitProvider implements GitProvider {
  private readonly installations = new Map<string, FakeInstallation>();
  private readonly codes = new Map<string, Set<string>>();
  private forcedError: GitProviderErrorCode | null = null;

  /** every call, e.g. `listRepositories:123`, for assertions */
  readonly calls: string[] = [];

  addInstallation(account: ProviderAccount, repositories: ProviderRepository[] = []): this {
    this.installations.set(account.externalId, { account, repositories });
    return this;
  }

  removeInstallation(externalId: string): this {
    this.installations.delete(externalId);
    return this;
  }

  setRepositories(installationExternalId: string, repositories: ProviderRepository[]): this {
    this.installation(installationExternalId).repositories = repositories;
    return this;
  }

  /** the OAuth `code` the fake accepts, and the installations its user can see */
  grantCode(code: string, installationExternalIds: string[]): this {
    this.codes.set(code, new Set(installationExternalIds));
    return this;
  }

  /** every following call fails with this code until `null` is passed */
  failWith(code: GitProviderErrorCode | null): this {
    this.forcedError = code;
    return this;
  }

  async getInstallation(externalId: string): Promise<ProviderAccount> {
    this.enter(`getInstallation:${externalId}`);
    return { ...this.installation(externalId).account };
  }

  async listRepositories(installationExternalId: string): Promise<ProviderRepository[]> {
    this.enter(`listRepositories:${installationExternalId}`);
    return this.installation(installationExternalId).repositories.map((repo) => ({ ...repo }));
  }

  async cloneCredentials(
    installationExternalId: string,
    repositoryExternalId: string,
  ): Promise<CloneCredentials> {
    this.enter(`cloneCredentials:${installationExternalId}:${repositoryExternalId}`);
    const repo = this.installation(installationExternalId).repositories.find(
      (candidate) => candidate.externalId === repositoryExternalId,
    );
    if (!repo) throw new GitProviderError('not_found');
    return {
      username: 'x-access-token',
      password: `fake-token-${installationExternalId}-${repositoryExternalId}`,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      cloneUrl: `${repo.htmlUrl}.git`,
    };
  }

  async userCanAccessInstallation(
    oauthCode: string,
    installationExternalId: string,
  ): Promise<boolean> {
    this.enter(`userCanAccessInstallation:${installationExternalId}`);
    return this.codes.get(oauthCode)?.has(installationExternalId) ?? false;
  }

  private enter(call: string): void {
    this.calls.push(call);
    if (this.forcedError) throw new GitProviderError(this.forcedError);
  }

  private installation(externalId: string): FakeInstallation {
    const installation = this.installations.get(externalId);
    if (!installation) throw new GitProviderError('installation_not_found');
    return installation;
  }
}
