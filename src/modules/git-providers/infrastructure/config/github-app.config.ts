import { createPrivateKey } from 'node:crypto';
import * as env from '$app/env/private';
import { createLogger } from '#lib/server/logger';
import type { GithubAppConfig } from '../../domain/github-app-config.domain';

const log = createLogger('git-providers');
const DEFAULT_API_URL = 'https://api.github.com';
const DEFAULT_WEB_URL = 'https://github.com';
const reported = new Set<string>();

function value(name: keyof typeof env): string | null {
  return env[name]?.trim() || null;
}

function disabled(reason: string): GithubAppConfig {
  if (!reported.has(reason)) {
    reported.add(reason);
    log.warn(`GitHub App integration disabled: ${reason}`);
  }
  return { enabled: false };
}

function normalizeUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/**
 * Reads GITHUB_APP_* on every call so tests and config reloads see fresh values. Never throws:
 * a missing or invalid value disables the integration and logs why (once per reason, never the
 * values themselves).
 */
export function readGithubAppConfig(): GithubAppConfig {
  const required = {
    appId: 'GITHUB_APP_ID',
    slug: 'GITHUB_APP_SLUG',
    clientId: 'GITHUB_APP_CLIENT_ID',
    clientSecret: 'GITHUB_APP_CLIENT_SECRET',
    privateKey: 'GITHUB_APP_PRIVATE_KEY',
    webhookSecret: 'GITHUB_APP_WEBHOOK_SECRET',
  } as const;

  const values: Record<keyof typeof required, string> = {} as never;
  const missing: string[] = [];
  for (const [key, name] of Object.entries(required) as [keyof typeof required, string][]) {
    const found = value(name as keyof typeof env);
    if (found) values[key] = found;
    else missing.push(name);
  }
  if (missing.length === 6) return { enabled: false }; // not configured at all: nothing to report
  if (missing.length > 0) return disabled(`${missing.join(', ')} not set`);

  if (!/^\d+$/.test(values.appId)) return disabled('GITHUB_APP_ID must be numeric');

  const privateKey = values.privateKey.replace(/\\n/g, '\n');
  try {
    createPrivateKey(privateKey);
  } catch {
    return disabled('GITHUB_APP_PRIVATE_KEY is not a valid PEM private key');
  }

  const apiUrl = normalizeUrl(value('GITHUB_API_URL') ?? DEFAULT_API_URL);
  if (!apiUrl) return disabled('GITHUB_API_URL is not a valid URL');
  const webUrl = normalizeUrl(value('GITHUB_WEB_URL') ?? DEFAULT_WEB_URL);
  if (!webUrl) return disabled('GITHUB_WEB_URL is not a valid URL');

  return {
    enabled: true,
    appId: values.appId,
    slug: values.slug,
    clientId: values.clientId,
    clientSecret: values.clientSecret,
    privateKey,
    webhookSecret: values.webhookSecret,
    apiUrl,
    webUrl,
  };
}
