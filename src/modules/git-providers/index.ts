import { createHash } from 'node:crypto';
import { passwordService } from '../auth';
import {
  GitConnectionService,
  type GitProviderGateway,
} from './application/git-connection.service';
import { GitWebhookService, loggingEventHandlers } from './application/git-webhook.service';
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

export const gitConnectionService = new GitConnectionService(
  new GitConnectionRepository(),
  gateway,
  { secret: () => passwordService.ensureEncryptionKey() },
);

/** Webhook events: log only until the repository catalog (#155) and the analysis queue (#158) plug in. */
export const gitWebhookService = new GitWebhookService(
  new GitConnectionRepository(),
  loggingEventHandlers,
);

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
