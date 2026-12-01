import { readFileSync } from 'node:fs';
import * as env from '$app/env/private';

export type GoogleChatAppConfig = {
  clientEmail: string;
  privateKey: string;
  tokenUri: string;
  projectNumber: string;
};

export class GoogleChatAppConfigError extends Error {}

export type GoogleChatAppStatus =
  | { configured: true; projectNumber: string; clientEmail: string }
  | { configured: false; reason: 'missing' | 'invalid' };

const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';

function value(raw: string | undefined): string | null {
  return (
    raw
      ?.trim()
      .replace(/^["']|["']$/g, '')
      .trim() || null
  );
}

function parseCredentials(raw: string): {
  clientEmail: string;
  privateKey: string;
  tokenUri: string;
} {
  let text = raw;
  if (!raw.startsWith('{')) {
    if (
      raw.startsWith('/') ||
      raw.startsWith('~') ||
      raw.startsWith('.') ||
      raw.endsWith('.json')
    ) {
      const path = raw.startsWith('~') ? `${process.env.HOME ?? ''}${raw.slice(1)}` : raw;
      try {
        text = readFileSync(path, 'utf8');
      } catch {
        throw new GoogleChatAppConfigError('GOOGLE_CHAT_APP_CREDENTIALS file cannot be read');
      }
    } else {
      text = Buffer.from(raw, 'base64').toString('utf8');
    }
  }
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new GoogleChatAppConfigError('GOOGLE_CHAT_APP_CREDENTIALS is not a JSON key');
  }
  const clientEmail = json.client_email;
  const privateKey = json.private_key;
  if (typeof clientEmail !== 'string' || typeof privateKey !== 'string') {
    throw new GoogleChatAppConfigError(
      'GOOGLE_CHAT_APP_CREDENTIALS lacks client_email/private_key',
    );
  }
  const tokenUri = typeof json.token_uri === 'string' ? json.token_uri : DEFAULT_TOKEN_URI;
  if (tokenUri !== DEFAULT_TOKEN_URI) {
    throw new GoogleChatAppConfigError('GOOGLE_CHAT_APP_CREDENTIALS has an unexpected token_uri');
  }
  return { clientEmail, privateKey, tokenUri };
}

let cache: { key: string; config: GoogleChatAppConfig } | null = null;

export function readGoogleChatAppConfig(): GoogleChatAppConfig | null {
  const credentials = value(env.GOOGLE_CHAT_APP_CREDENTIALS);
  const projectNumber = value(env.GOOGLE_CHAT_APP_PROJECT_NUMBER);
  if (!credentials && !projectNumber) return null;
  if (!credentials || !projectNumber) {
    throw new GoogleChatAppConfigError(
      'GOOGLE_CHAT_APP_CREDENTIALS and GOOGLE_CHAT_APP_PROJECT_NUMBER must be set together',
    );
  }
  if (!/^\d{6,20}$/.test(projectNumber)) {
    throw new GoogleChatAppConfigError('GOOGLE_CHAT_APP_PROJECT_NUMBER must be the project number');
  }
  const key = `${credentials}\u0000${projectNumber}`;
  if (cache?.key === key) return cache.config;
  const config = { ...parseCredentials(credentials), projectNumber };
  cache = { key, config };
  return config;
}

export function googleChatAppStatus(): GoogleChatAppStatus {
  try {
    const config = readGoogleChatAppConfig();
    return config
      ? { configured: true, projectNumber: config.projectNumber, clientEmail: config.clientEmail }
      : { configured: false, reason: 'missing' };
  } catch {
    return { configured: false, reason: 'invalid' };
  }
}
