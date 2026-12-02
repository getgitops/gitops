import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseGithubEvent, verifyGithubSignature } from './github-webhook';

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(`test/fixtures/github/${name}.json`, 'utf8'));
}

describe('verifyGithubSignature', () => {
  const secret = 'webhook-secret';
  const body = new TextEncoder().encode('{"zen":"ok"}');
  const sign = (data: Uint8Array, key = secret) =>
    `sha256=${createHmac('sha256', key).update(data).digest('hex')}`;

  it('accepts the signature of the raw body', () => {
    expect(verifyGithubSignature(body, sign(body), secret)).toBe(true);
  });

  it('rejects another secret, another body, a missing or malformed header', () => {
    expect(verifyGithubSignature(body, sign(body, 'other'), secret)).toBe(false);
    expect(verifyGithubSignature(new TextEncoder().encode('{}'), sign(body), secret)).toBe(false);
    expect(verifyGithubSignature(body, null, secret)).toBe(false);
    expect(verifyGithubSignature(body, 'sha256=', secret)).toBe(false);
    expect(verifyGithubSignature(body, 'sha256=zz', secret)).toBe(false);
    expect(verifyGithubSignature(body, sign(body).slice(7), secret)).toBe(false);
    expect(verifyGithubSignature(body, sign(body).replace('sha256=', 'sha1='), secret)).toBe(false);
    expect(verifyGithubSignature(body, sign(body), '')).toBe(false);
  });
});

describe('parseGithubEvent', () => {
  it('maps the installation actions', () => {
    const action = (name: string, event = 'installation') => {
      const parsed = parseGithubEvent(event, fixture(name));
      return parsed?.type === 'installation' ? parsed : null;
    };
    expect(action('installation-created')).toEqual({
      type: 'installation',
      installationExternalId: '1001',
      action: 'created',
    });
    expect(action('installation-deleted')?.action).toBe('deleted');
    expect(action('installation-suspend')?.action).toBe('suspended');
    expect(action('installation-unsuspend')?.action).toBe('unsuspended');
    expect(action('installation-permissions')?.action).toBe('permissions_accepted');
  });

  it('maps repositories added and removed from an installation', () => {
    expect(
      parseGithubEvent('installation_repositories', fixture('installation-repositories-added')),
    ).toEqual({
      type: 'repositories_changed',
      installationExternalId: '1001',
      added: [
        { externalId: '2002', fullName: 'acme/web' },
        { externalId: '2003', fullName: 'acme/infra' },
      ],
      removed: [],
    });
    expect(
      parseGithubEvent('installation_repositories', fixture('installation-repositories-removed')),
    ).toMatchObject({ added: [], removed: [{ externalId: '2003', fullName: 'acme/infra' }] });
  });

  it('maps repository events', () => {
    expect(parseGithubEvent('repository', fixture('repository-renamed'))).toEqual({
      type: 'repository',
      installationExternalId: '1001',
      action: 'renamed',
      repository: {
        externalId: '2002',
        fullName: 'acme/web-app',
        defaultBranch: 'main',
        archived: false,
        private: false,
      },
    });
    expect(parseGithubEvent('repository', fixture('repository-archived'))).toMatchObject({
      action: 'archived',
      repository: { archived: true },
    });
    expect(parseGithubEvent('repository', fixture('repository-deleted'))).toMatchObject({
      action: 'deleted',
    });
    expect(
      parseGithubEvent('repository', {
        ...(fixture('repository-deleted') as object),
        action: 'created',
      }),
    ).toBeNull();
  });

  it('maps a push to a branch with the first line of the head commit', () => {
    expect(parseGithubEvent('push', fixture('push-branch'))).toEqual({
      type: 'push',
      installationExternalId: '1001',
      repository: { externalId: '2002', fullName: 'acme/web', defaultBranch: 'main' },
      ref: 'refs/heads/main',
      branch: 'main',
      sha: '2'.repeat(40),
      before: '1'.repeat(40),
      pusher: 'octo-user',
      headCommit: { message: 'Fix the build', timestamp: '2026-11-20T10:15:30+01:00' },
    });
  });

  it('trims long commit messages to 200 characters', () => {
    const payload = fixture('push-branch') as any;
    payload.head_commit.message = 'x'.repeat(500);
    const event = parseGithubEvent('push', payload);
    expect(event?.type === 'push' && event.headCommit?.message).toHaveLength(200);
  });

  it('ignores tags, deleted branches, zero shas, ping and unknown events', () => {
    expect(parseGithubEvent('push', fixture('push-tag'))).toBeNull();
    expect(parseGithubEvent('push', fixture('push-branch-deleted'))).toBeNull();
    const zero = { ...(fixture('push-branch') as object), after: '0'.repeat(40) };
    expect(parseGithubEvent('push', zero)).toBeNull();
    expect(parseGithubEvent('ping', fixture('ping'))).toBeNull();
    expect(parseGithubEvent('issues', fixture('push-branch'))).toBeNull();
    expect(parseGithubEvent('push', null)).toBeNull();
    expect(parseGithubEvent('push', {})).toBeNull();
  });
});
