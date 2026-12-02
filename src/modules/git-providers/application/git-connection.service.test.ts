import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RecordingEventBus } from '#lib/server/events/testing';
import { signToken } from '#lib/server/infra/tokens';
import { GitConnectionError } from '../domain/git-connection.domain';
import type { GitProvider, GitProviderId } from '../domain/git-provider';
import { InMemoryGitConnectionRepository } from '../infrastructure/repositories/in-memory.repositories';
import {
  GitConnectionService,
  UsedNonces,
  type GitProviderGateway,
} from './git-connection.service';
import { FakeGitProvider } from './testing';

const SECRET = 'test-encryption-key';
const acme = {
  externalId: '1001',
  login: 'acme',
  type: 'organization',
  repositorySelection: 'all',
} as const;
const acmeLabs = {
  ...acme,
  externalId: '1002',
  login: 'acme-labs',
  repositorySelection: 'selected',
} as const;

function createFixture() {
  const repository = new InMemoryGitConnectionRepository();
  const provider = new FakeGitProvider()
    .addInstallation(acme)
    .addInstallation(acmeLabs)
    .grantCode('code-1', ['1001', '1002']);
  let configured = true;
  const gateway: GitProviderGateway = {
    provider: (_id: GitProviderId): GitProvider | null => (configured ? provider : null),
    installUrl: (_id, state) =>
      configured
        ? `https://github.test/apps/gitops/installations/new?${new URLSearchParams({ state })}`
        : null,
  };
  let clock = 1_700_000_000_000;
  let ids = 0;
  const events = new RecordingEventBus();
  const service = new GitConnectionService(repository, gateway, {
    secret: () => SECRET,
    nonces: new UsedNonces(),
    now: () => clock,
    generateId: () => `conn-${++ids}`,
    events,
  });
  return {
    events,
    repository,
    provider,
    service,
    setConfigured: (value: boolean) => (configured = value),
    advance: (ms: number) => (clock += ms),
    now: () => clock,
  };
}

type Fixture = ReturnType<typeof createFixture>;

function stateFrom(url: string): string {
  return new URL(url).searchParams.get('state') ?? '';
}

function begin(fx: Fixture, organizationId = 'org-1', userId = 'user-1') {
  return stateFrom(fx.service.beginConnect({ organizationId, userId, provider: 'github' }));
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof GitConnectionError) return error.code;
    throw error;
  }
  throw new Error('expected a GitConnectionError');
}

describe('GitConnectionService', () => {
  let fx: Fixture;
  beforeEach(() => {
    fx = createFixture();
  });

  describe('beginConnect', () => {
    it('returns the install URL with a signed state', () => {
      const url = fx.service.beginConnect({
        organizationId: 'org-1',
        userId: 'user-1',
        provider: 'github',
      });
      expect(url.startsWith('https://github.test/apps/gitops/installations/new?state=')).toBe(true);
      expect(fx.service.peekState(stateFrom(url), 'user-1')).toEqual({ organizationId: 'org-1' });
    });

    it('refuses when the integration is not configured', () => {
      fx.setConfigured(false);
      expect(() =>
        fx.service.beginConnect({ organizationId: 'org-1', userId: 'user-1', provider: 'github' }),
      ).toThrowError(expect.objectContaining({ code: 'not_configured' }));
    });
  });

  describe('completeConnect', () => {
    const complete = (fx: Fixture, overrides: Record<string, unknown> = {}) =>
      fx.service.completeConnect({
        state: 'state' in overrides ? (overrides.state as string) : begin(fx),
        installationId: '1001',
        code: 'code-1',
        setupAction: 'install',
        userId: 'user-1',
        ...overrides,
      });

    it('creates the connection named after the account login', async () => {
      const { connection, organizationId } = await complete(fx);
      expect(organizationId).toBe('org-1');
      expect(connection).toMatchObject({
        id: 'conn-1',
        organizationId: 'org-1',
        provider: 'github',
        name: 'acme',
        externalId: '1001',
        accountLogin: 'acme',
        accountType: 'organization',
        repositorySelection: 'all',
        status: 'active',
        createdBy: 'user-1',
        lastSyncedAt: null,
        lastError: null,
      });
      expect(fx.repository.rows).toHaveLength(1);
      expect(fx.provider.calls).toEqual(['userCanAccessInstallation:1001', 'getInstallation:1001']);
    });

    it('rejects a missing, tampered or foreign state', async () => {
      expect(await codeOf(complete(fx, { state: '' }))).toBe('invalid_state');
      expect(await codeOf(complete(fx, { state: null }))).toBe('invalid_state');
      expect(await codeOf(complete(fx, { state: `${begin(fx)}x` }))).toBe('invalid_state');
      const other = signToken(
        'something-else',
        { organizationId: 'org-1', userId: 'user-1', nonce: 'n' },
        { secret: SECRET, ttlMs: 60_000, now: fx.now() },
      );
      expect(await codeOf(complete(fx, { state: other }))).toBe('invalid_state');
      expect(fx.repository.rows).toHaveLength(0);
    });

    it('rejects an expired state', async () => {
      const state = begin(fx);
      fx.advance(16 * 60 * 1000);
      expect(await codeOf(complete(fx, { state }))).toBe('invalid_state');
    });

    it('rejects a state that was already used', async () => {
      const state = begin(fx);
      await complete(fx, { state });
      expect(await codeOf(complete(fx, { state }))).toBe('state_used');
      expect(fx.repository.rows).toHaveLength(1);
    });

    it('rejects a state issued to another user without burning it', async () => {
      const state = begin(fx, 'org-1', 'user-1');
      expect(await codeOf(complete(fx, { state, userId: 'user-2' }))).toBe('user_mismatch');
      expect((await complete(fx, { state })).connection.name).toBe('acme');
    });

    it('requires the OAuth code', async () => {
      expect(await codeOf(complete(fx, { code: null }))).toBe('missing_code');
      expect(await codeOf(complete(fx, { code: '  ' }))).toBe('missing_code');
      expect(fx.repository.rows).toHaveLength(0);
    });

    it('rejects a user who cannot see the installation', async () => {
      fx.provider.grantCode('code-2', ['9999']);
      expect(await codeOf(complete(fx, { code: 'code-2' }))).toBe('not_owner');
      expect(await codeOf(complete(fx, { code: 'unknown' }))).toBe('not_owner');
      expect(fx.provider.calls).not.toContain('getInstallation:1001');
      expect(fx.repository.rows).toHaveLength(0);
    });

    it('refuses an installation that belongs to another organization', async () => {
      await complete(fx);
      const code = await codeOf(
        complete(fx, { state: begin(fx, 'org-2', 'user-2'), userId: 'user-2' }),
      );
      expect(code).toBe('installation_taken');
      expect(fx.repository.rows).toHaveLength(1);
      expect(fx.repository.rows[0].organizationId).toBe('org-1');
    });

    it('reactivates a removed connection of the same organization', async () => {
      const { connection } = await complete(fx);
      await fx.service.rename(connection.id, 'org-1', 'Main account');
      await fx.service.remove(connection.id, 'org-1');
      fx.provider.addInstallation({
        ...acme,
        login: 'acme-renamed',
        repositorySelection: 'selected',
      });

      const again = await complete(fx);
      expect(again.connection).toMatchObject({
        id: connection.id,
        name: 'Main account',
        status: 'active',
        accountLogin: 'acme-renamed',
        repositorySelection: 'selected',
      });
      expect(fx.repository.rows).toHaveLength(1);
    });

    it('publishes connection.created after saving, never with secrets', async () => {
      const { connection } = await complete(fx);

      expect(fx.events.types()).toEqual(['git_provider.connection.created']);
      const [event] = fx.events.ofType('git_provider.connection.created');
      expect(event.scope).toEqual({ organizationId: 'org-1' });
      expect(event.payload).toEqual({
        connectionId: connection.id,
        name: 'acme',
        provider: 'github',
        accountLogin: 'acme',
        reactivated: false,
      });
      expect(JSON.stringify(event.payload)).not.toContain('code-1');
    });

    it('publishes connection.created with reactivated when a removed one comes back', async () => {
      const { connection } = await complete(fx);
      await fx.service.remove(connection.id, 'org-1');
      fx.events.clear();

      await complete(fx);

      expect(fx.events.ofType('git_provider.connection.created').map((e) => e.payload)).toEqual([
        expect.objectContaining({ connectionId: connection.id, reactivated: true }),
      ]);
    });

    it('publishes nothing when the connection is refused', async () => {
      await codeOf(complete(fx, { code: '' }));
      await codeOf(complete(fx, { state: 'tampered' }));
      expect(fx.events.events).toEqual([]);
    });

    it('allows several connections in the same organization', async () => {
      await complete(fx);
      await complete(fx, { installationId: '1002' });
      const list = await fx.service.listByOrganization('org-1');
      expect(list.map((connection) => connection.name)).toEqual(['acme', 'acme-labs']);
    });

    it('maps provider failures to short codes', async () => {
      fx.provider.failWith('rate_limited');
      expect(await codeOf(complete(fx))).toBe('provider_error');
      fx.provider.failWith('not_configured');
      expect(await codeOf(complete(fx))).toBe('not_configured');
      fx.provider.failWith(null);
      fx.provider.removeInstallation('1001');
      expect(await codeOf(complete(fx))).toBe('provider_error');
    });

    it('refuses when the integration is not configured', async () => {
      const state = begin(fx);
      fx.setConfigured(false);
      expect(await codeOf(complete(fx, { state }))).toBe('not_configured');
    });

    describe('setup_action=update', () => {
      it('returns the existing connection without a code, but still needs a valid state', async () => {
        const { connection } = await complete(fx);
        fx.provider.calls.length = 0;

        const updated = await complete(fx, { setupAction: 'update', code: null });
        expect(updated.connection.id).toBe(connection.id);
        expect(fx.provider.calls).toEqual([]);

        expect(await codeOf(complete(fx, { setupAction: 'update', code: null, state: '' }))).toBe(
          'invalid_state',
        );
      });

      it('does not skip the checks for an unknown or foreign installation', async () => {
        expect(await codeOf(complete(fx, { setupAction: 'update', code: null }))).toBe(
          'missing_code',
        );
        await complete(fx);
        const foreign = complete(fx, {
          setupAction: 'update',
          code: null,
          state: begin(fx, 'org-2', 'user-2'),
          userId: 'user-2',
        });
        expect(await codeOf(foreign)).toBe('missing_code');
      });
    });
  });

  describe('rename and remove', () => {
    async function connect(organizationId = 'org-1') {
      const { connection } = await fx.service.completeConnect({
        state: begin(fx, organizationId),
        installationId: '1001',
        code: 'code-1',
        userId: 'user-1',
      });
      return connection;
    }

    it('renames, trimming the name', async () => {
      const connection = await connect();
      const renamed = await fx.service.rename(connection.id, 'org-1', '  Acme prod  ');
      expect(renamed.name).toBe('Acme prod');
    });

    it('rejects an empty or too long name', async () => {
      const connection = await connect();
      expect(await codeOf(fx.service.rename(connection.id, 'org-1', '   '))).toBe('invalid_name');
      expect(await codeOf(fx.service.rename(connection.id, 'org-1', 'x'.repeat(81)))).toBe(
        'invalid_name',
      );
      expect((await fx.service.rename(connection.id, 'org-1', 'x'.repeat(80))).name).toHaveLength(
        80,
      );
    });

    it('marks a connection as removed without deleting the row', async () => {
      const connection = await connect();
      const removed = await fx.service.remove(connection.id, 'org-1');
      expect(removed.status).toBe('removed');
      expect(fx.repository.rows).toHaveLength(1);
      expect((await fx.service.listByOrganization('org-1'))[0].status).toBe('removed');
    });

    it('publishes connection.removed once, after the write', async () => {
      const connection = await connect();
      fx.events.clear();
      await fx.service.remove(connection.id, 'org-1');
      await fx.service.remove(connection.id, 'org-1');

      expect(fx.repository.rows[0].status).toBe('removed');
      expect(fx.events.ofType('git_provider.connection.removed')).toHaveLength(1);
      const [event] = fx.events.ofType('git_provider.connection.removed');
      expect(event.scope).toEqual({ organizationId: 'org-1' });
      expect(event.payload).toMatchObject({ connectionId: connection.id, reason: 'user' });
    });

    it('does not publish when the connection belongs to another organization', async () => {
      const connection = await connect();
      fx.events.clear();
      await codeOf(fx.service.remove(connection.id, 'org-2'));
      expect(fx.events.events).toEqual([]);
    });

    it('tells the catalog when a connection is removed, once', async () => {
      const onRemoved = vi.fn();
      const service = new GitConnectionService(
        fx.repository,
        { provider: () => fx.provider, installUrl: () => null },
        { secret: () => SECRET, nonces: new UsedNonces(), onRemoved },
      );
      const connection = await connect();
      await service.remove(connection.id, 'org-1');
      await service.remove(connection.id, 'org-1');
      expect(onRemoved).toHaveBeenCalledTimes(1);
      expect(onRemoved).toHaveBeenCalledWith(expect.objectContaining({ id: connection.id }));
    });

    it('treats a connection of another organization as not found', async () => {
      const connection = await connect();
      expect(await codeOf(fx.service.rename(connection.id, 'org-2', 'x'))).toBe('not_found');
      expect(await codeOf(fx.service.remove(connection.id, 'org-2'))).toBe('not_found');
      expect(await codeOf(fx.service.remove('missing', 'org-1'))).toBe('not_found');
      expect(fx.repository.rows[0]).toMatchObject({ name: 'acme', status: 'active' });
    });
  });
});
