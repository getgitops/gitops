import { createHash } from 'node:crypto';
import { GithubProvider } from './infrastructure/github/github-provider';
import { readGithubAppConfig } from './infrastructure/config/github-app.config';
import type { GitProvider, GitProviderId } from './domain/git-provider';

export * from './domain/git-provider';
export type { EnabledGithubAppConfig, GithubAppConfig } from './domain/github-app-config.domain';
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
