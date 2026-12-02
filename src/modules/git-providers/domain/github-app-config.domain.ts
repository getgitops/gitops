export interface EnabledGithubAppConfig {
  enabled: true;
  appId: string;
  slug: string;
  clientId: string;
  clientSecret: string;
  /** PEM with real newlines */
  privateKey: string;
  webhookSecret: string;
  apiUrl: string;
  webUrl: string;
}

export interface DisabledGithubAppConfig {
  enabled: false;
}

/** GitHub App settings from GITHUB_APP_*; misconfiguration counts as disabled. */
export type GithubAppConfig = EnabledGithubAppConfig | DisabledGithubAppConfig;
