import { signToken, verifySignedToken } from '#lib/server/infra/tokens';
import {
  GitConnectionDomain,
  GitConnectionError,
  normalizeConnectionName,
  type GitConnectionRow,
} from '../domain/git-connection.domain';
import { createLogger } from '#lib/server/logger';
import { publishAfterWrite } from '#lib/server/events';
import { GitProviderError, type GitProvider, type GitProviderId } from '../domain/git-provider';
import type { GitConnectionRepositoryPort } from '../infrastructure/repositories/git-connection.repository';
import { connectionPayload, type GitProviderEventPublisher } from './provider-events';

const log = createLogger('git-connections');

const STATE_PURPOSE = 'git-connect';
export const CONNECT_STATE_TTL_MS = 15 * 60 * 1000;

/** What the service needs from the providers; the composition root wires the real ones. */
export interface GitProviderGateway {
  /** The client of a provider, or null when it is not configured. */
  provider(id: GitProviderId): GitProvider | null;
  /** Where the provider installs its app, carrying `state` back to the setup URL; null if off. */
  installUrl(id: GitProviderId, state: string): string | null;
}

/** Nonces already used, in memory and per process; entries drop once their state has expired. */
export class UsedNonces {
  private readonly used = new Map<string, number>();

  /** Marks `nonce` as used; false when it already was. */
  consume(nonce: string, expiresAtMs: number, now = Date.now()): boolean {
    for (const [key, expiry] of this.used) {
      if (expiry <= now) this.used.delete(key);
    }
    if (this.used.has(nonce)) return false;
    this.used.set(nonce, expiresAtMs);
    return true;
  }
}

const NONCES_KEY = Symbol.for('gitops.git-providers.used-nonces');
type GlobalWithNonces = typeof globalThis & { [NONCES_KEY]?: UsedNonces };

/** One per process, on `globalThis`: dev evaluates the server code in more than one module runner. */
export function processUsedNonces(): UsedNonces {
  const scope = globalThis as GlobalWithNonces;
  return (scope[NONCES_KEY] ??= new UsedNonces());
}

export type GitConnectionServiceOptions = {
  /** HMAC secret of the `state` (`GITDB_ENCRYPTION_KEY`). */
  secret: () => string;
  nonces?: UsedNonces;
  now?: () => number;
  generateId?: () => string;
  /** runs after a connection is removed: the repository catalog disconnects its repositories */
  onRemoved?: (connection: GitConnectionDomain) => Promise<void> | void;
  /** `git_provider.connection.created` / `.removed` are published here, after the write */
  events?: GitProviderEventPublisher;
};

export type BeginConnectInput = {
  organizationId: string;
  userId: string;
  provider: GitProviderId;
};

export type CompleteConnectInput = {
  provider?: GitProviderId;
  /** the signed `state` that `beginConnect` put in the install URL */
  state: string | null | undefined;
  installationId: string | null | undefined;
  /** the OAuth code of the installation flow; GitHub may omit it on `update` */
  code?: string | null;
  setupAction?: string | null;
  /** the signed-in user */
  userId: string;
};

type ConnectState = { organizationId: string; userId: string; nonce: string };

export class GitConnectionService {
  private readonly nonces: UsedNonces;
  private readonly now: () => number;
  private readonly generateId: () => string;

  constructor(
    private readonly connections: GitConnectionRepositoryPort,
    private readonly gateway: GitProviderGateway,
    private readonly options: GitConnectionServiceOptions,
  ) {
    this.nonces = options.nonces ?? processUsedNonces();
    this.now = options.now ?? Date.now;
    this.generateId = options.generateId ?? (() => crypto.randomUUID());
  }

  listByOrganization(organizationId: string): Promise<GitConnectionDomain[]> {
    return this.connections.listByOrganization(organizationId);
  }

  /** The provider's install URL, carrying a signed `state` bound to the organization and user. */
  beginConnect(input: BeginConnectInput): string {
    if (!this.gateway.provider(input.provider)) throw new GitConnectionError('not_configured');
    const state = signToken(
      STATE_PURPOSE,
      {
        organizationId: input.organizationId,
        userId: input.userId,
        nonce: crypto.randomUUID(),
      } satisfies ConnectState,
      { secret: this.options.secret(), ttlMs: CONNECT_STATE_TTL_MS, now: this.now() },
    );
    const url = this.gateway.installUrl(input.provider, state);
    if (!url) throw new GitConnectionError('not_configured');
    return url;
  }

  /**
   * Reads the `state` of a setup request without consuming it, so the caller can learn which
   * organization it belongs to (and check permissions) before `completeConnect`. Null when the
   * state is invalid, expired or was issued to another user.
   */
  peekState(state: string | null | undefined, userId: string): { organizationId: string } | null {
    const payload = this.readState(state);
    if (!payload || payload.userId !== userId) return null;
    return { organizationId: payload.organizationId };
  }

  /**
   * Finishes the install flow of the ADR: the state proves who started it, the OAuth code proves
   * the user can see the installation, and only then is the installation linked to the
   * organization of the state.
   */
  async completeConnect(
    input: CompleteConnectInput,
  ): Promise<{ connection: GitConnectionDomain; organizationId: string }> {
    const providerId = input.provider ?? 'github';

    // 1. the state: signature, expiry, same user, single use
    const payload = this.readState(input.state);
    if (!payload) throw new GitConnectionError('invalid_state');
    if (payload.userId !== input.userId) throw new GitConnectionError('user_mismatch');
    if (!this.nonces.consume(payload.nonce, payload.exp * 1000, this.now())) {
      throw new GitConnectionError('state_used');
    }
    const organizationId = payload.organizationId;

    const installationId = (input.installationId ?? '').trim();
    if (!installationId) throw new GitConnectionError('not_owner');
    const existing = await this.connections.findByExternalId(providerId, installationId);

    // repositories changed on the provider: the installation is already ours, nothing to prove
    if (
      input.setupAction === 'update' &&
      existing &&
      existing.organizationId === organizationId &&
      existing.status !== 'removed'
    ) {
      return { connection: existing, organizationId };
    }

    // 2. the user can see the installation
    const provider = this.gateway.provider(providerId);
    if (!provider) throw new GitConnectionError('not_configured');
    const code = (input.code ?? '').trim();
    if (!code) throw new GitConnectionError('missing_code');
    const allowed = await this.callProvider(() =>
      provider.userCanAccessInstallation(code, installationId),
    );
    if (!allowed) throw new GitConnectionError('not_owner');

    // 3. the account behind the installation, from the provider and not from the request
    const account = await this.callProvider(() => provider.getInstallation(installationId));

    // 4. create, reactivate, or refuse when another organization owns it
    if (existing) {
      if (existing.organizationId !== organizationId) {
        throw new GitConnectionError('installation_taken');
      }
      await this.connections.update(existing.id, {
        status: 'active',
        accountLogin: account.login,
        accountType: account.type,
        repositorySelection: account.repositorySelection,
        lastError: null,
      });
      const reactivated = (await this.connections.findById(existing.id)) ?? existing;
      await this.publishCreated(reactivated, true);
      return { connection: reactivated, organizationId };
    }

    const at = new Date(this.now()).toISOString();
    const row: GitConnectionRow = {
      id: this.generateId(),
      organizationId,
      provider: providerId,
      name: normalizeConnectionName(account.login),
      externalId: installationId,
      accountLogin: account.login,
      accountType: account.type,
      repositorySelection: account.repositorySelection,
      status: 'active',
      createdBy: input.userId,
      lastSyncedAt: null,
      lastError: null,
      createdAt: at,
      updatedAt: at,
    };
    await this.connections.create(row);
    const connection = new GitConnectionDomain(row);
    await this.publishCreated(connection, false);
    return { connection, organizationId };
  }

  async rename(id: string, organizationId: string, name: unknown): Promise<GitConnectionDomain> {
    const connection = await this.find(id, organizationId);
    await this.connections.update(id, { name: normalizeConnectionName(name) });
    return (await this.connections.findById(id)) ?? connection;
  }

  /**
   * Marks the connection `removed`; the row stays (its services and history are kept). The App
   * itself is uninstalled on the provider by the user.
   */
  async remove(id: string, organizationId: string): Promise<GitConnectionDomain> {
    const connection = await this.find(id, organizationId);
    if (connection.status === 'removed') return connection;
    await this.connections.update(id, { status: 'removed' });
    await this.options.onRemoved?.(connection);
    await publishAfterWrite(
      this.options.events,
      log,
      'git_provider.connection.removed',
      { ...connectionPayload(connection), reason: 'user' },
      { organizationId },
    );
    return (await this.connections.findById(id)) ?? connection;
  }

  private publishCreated(connection: GitConnectionDomain, reactivated: boolean) {
    return publishAfterWrite(
      this.options.events,
      log,
      'git_provider.connection.created',
      { ...connectionPayload(connection), reactivated },
      { organizationId: connection.organizationId },
    );
  }

  /** A connection of that organization; any other id is `not_found`, as if it did not exist. */
  private async find(id: string, organizationId: string): Promise<GitConnectionDomain> {
    const connection = await this.connections.findById(id);
    if (!connection || connection.organizationId !== organizationId) {
      throw new GitConnectionError('not_found');
    }
    return connection;
  }

  private readState(state: string | null | undefined) {
    if (!state) return null;
    const payload = verifySignedToken<ConnectState>(STATE_PURPOSE, state, {
      secret: this.options.secret(),
      now: this.now(),
    });
    if (
      !payload ||
      typeof payload.organizationId !== 'string' ||
      typeof payload.userId !== 'string' ||
      typeof payload.nonce !== 'string' ||
      !payload.organizationId ||
      !payload.userId ||
      !payload.nonce
    ) {
      return null;
    }
    return payload;
  }

  private async callProvider<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof GitProviderError) {
        throw new GitConnectionError(
          error.code === 'not_configured' ? 'not_configured' : 'provider_error',
          { cause: error },
        );
      }
      throw error;
    }
  }
}
