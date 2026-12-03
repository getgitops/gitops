import { generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const warn = vi.hoisted(() => vi.fn());
vi.mock('#lib/server/logger', () => ({ createLogger: () => ({ warn }) }));

const KEYS = [
  'GITHUB_APP_ID',
  'GITHUB_APP_SLUG',
  'GITHUB_APP_CLIENT_ID',
  'GITHUB_APP_CLIENT_SECRET',
  'GITHUB_APP_PRIVATE_KEY',
  'GITHUB_APP_WEBHOOK_SECRET',
  'GITHUB_API_URL',
  'GITHUB_WEB_URL',
];
const original = new Map<string, string | undefined>();
const pem = generateKeyPairSync('rsa', { modulusLength: 2048 })
  .privateKey.export({ type: 'pkcs8', format: 'pem' })
  .toString();

beforeEach(() => {
  vi.resetModules();
  warn.mockClear();
  for (const key of KEYS) {
    original.set(key, process.env[key]);
    delete process.env[key];
  }
});

afterEach(() => {
  for (const key of KEYS) {
    const value = original.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function setAll() {
  process.env.GITHUB_APP_ID = '12345';
  process.env.GITHUB_APP_SLUG = 'gitops-dev';
  process.env.GITHUB_APP_CLIENT_ID = 'Iv1.abc';
  process.env.GITHUB_APP_CLIENT_SECRET = 'client-secret';
  process.env.GITHUB_APP_PRIVATE_KEY = pem;
  process.env.GITHUB_APP_WEBHOOK_SECRET = 'webhook-secret';
}

async function read() {
  const { readGithubAppConfig } = await import('./github-app.config');
  return readGithubAppConfig();
}

describe('readGithubAppConfig', () => {
  it('is disabled and silent when nothing is configured', async () => {
    expect(await read()).toEqual({ enabled: false });
    expect(warn).not.toHaveBeenCalled();
  });

  it('reads a valid configuration with default URLs', async () => {
    setAll();
    expect(await read()).toMatchObject({
      enabled: true,
      appId: '12345',
      slug: 'gitops-dev',
      clientId: 'Iv1.abc',
      apiUrl: 'https://api.github.com',
      webUrl: 'https://github.com',
    });
  });

  it('accepts a key with escaped newlines', async () => {
    setAll();
    process.env.GITHUB_APP_PRIVATE_KEY = pem.trim().replace(/\n/g, '\\n');
    const config = await read();
    expect(config).toMatchObject({ enabled: true });
    expect(config.enabled && config.privateKey).toBe(pem.trim());
  });

  it.each(KEYS.slice(0, 6))('is disabled when %s is missing', async (name) => {
    setAll();
    delete process.env[name];
    expect(await read()).toEqual({ enabled: false });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain(name);
  });

  it('is disabled for an invalid key without logging it', async () => {
    setAll();
    process.env.GITHUB_APP_PRIVATE_KEY = 'not-a-pem-SECRETMARKER';
    expect(await read()).toEqual({ enabled: false });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('SECRETMARKER');
  });

  it('is disabled for a non-numeric id or invalid URLs', async () => {
    setAll();
    process.env.GITHUB_APP_ID = 'abc';
    expect(await read()).toEqual({ enabled: false });

    setAll();
    process.env.GITHUB_API_URL = 'not a url';
    expect(await read()).toEqual({ enabled: false });

    setAll();
    process.env.GITHUB_WEB_URL = 'ftp://github.com';
    expect(await read()).toEqual({ enabled: false });
  });

  it('logs each reason once', async () => {
    const { readGithubAppConfig } = await import('./github-app.config');
    setAll();
    delete process.env.GITHUB_APP_SLUG;
    readGithubAppConfig();
    readGithubAppConfig();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
