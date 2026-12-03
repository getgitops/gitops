import crypto from 'crypto';
import type { ApiKeyView, AuthenticatedApiKey, SessionRole } from '../domain/entities';
import type { RoleDomain } from '../domain/role.domain';
import { hasActiveMcpConnection } from '../domain/mcp-connection';
import { ApiKeyRepository } from '../infrastructure/repositories/apikey.repository';
import { publishAfterWrite, type EventPublisher } from '#lib/server/events/publish';
import { resolveProjectScope } from '#lib/server/events/scope';
import { createLogger } from '#lib/server/logger';

const log = createLogger('api-keys');

const TOKEN_PREFIX = 'gvs_';
const PREFIX_LENGTH = 10;
/**
 * `lastUsedAt` is only refreshed when it is older than this: every authenticated request used to
 * rewrite the api_keys table (a CI run is several requests), for a timestamp the UI shows to the
 * minute at most.
 */
export const LAST_USED_REFRESH_MS = 10 * 60_000;

function hashApiKey(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function generateToken(): { token: string; keyPrefix: string; keyHash: string } {
  const token = `${TOKEN_PREFIX}${crypto.randomBytes(24).toString('hex')}`;
  return { token, keyPrefix: token.slice(0, PREFIX_LENGTH), keyHash: hashApiKey(token) };
}

const REFRESH_PREFIX = 'gvr_';

function generateRefreshToken(): { refreshToken: string; refreshHash: string } {
  const refreshToken = `${REFRESH_PREFIX}${crypto.randomBytes(32).toString('hex')}`;
  return { refreshToken, refreshHash: hashApiKey(refreshToken) };
}

export type OAuthKeyResult = {
  /** Clear-text access token (`gvs_…`), only returned here. */
  token: string;
  /** Clear-text refresh token (`gvr_…`), only returned here. */
  refreshToken: string;
  key: ApiKeyView;
};

type RoleLookup = {
  findById(id: string): Promise<RoleDomain | null>;
};

type ProjectLookup = {
  getProject(id: string): Promise<{ id: string; organization?: { id: string } | null } | null>;
};

type UserLookup = {
  findById(id: string): Promise<{ disabled?: boolean; status?: string } | null>;
};

function isStaleUsage(lastUsedAt: string | null | undefined): boolean {
  if (!lastUsedAt) return true;
  const last = new Date(lastUsedAt).getTime();
  return !Number.isFinite(last) || Date.now() - last >= LAST_USED_REFRESH_MS;
}

export class ApiKeysService {
  constructor(
    private readonly apiKeyRepository: ApiKeyRepository,
    private readonly roleRepository?: RoleLookup,
    private readonly projectLookup?: ProjectLookup,
    private readonly events?: EventPublisher,
    private readonly userLookup?: UserLookup,
  ) {}

  async listActiveApiKeys(userId: string): Promise<ApiKeyView[]> {
    return this.apiKeyRepository.listByUser(userId);
  }

  /** Whether the user has an active MCP connection (OAuth or manual). Read-only: no GitDB writes. */
  async hasActiveMcpConnection(userId: string): Promise<boolean> {
    return hasActiveMcpConnection(await this.apiKeyRepository.listByUser(userId));
  }

  async listActiveApiKeysByProject(projectId: string): Promise<ApiKeyView[]> {
    return this.apiKeyRepository.listByProject(projectId);
  }

  async validateApiKey(token: string): Promise<boolean> {
    return (await this.resolveApiKey(token)) !== null;
  }

  /** Looks up a key by its clear-text token and records the usage. Revoked, rotated and expired keys resolve to `null`. */
  async resolveApiKey(token: string): Promise<ApiKeyView | null> {
    const normalized = token.trim();
    if (!normalized.startsWith(TOKEN_PREFIX)) {
      return null;
    }

    const key = await this.apiKeyRepository.findValidByHash(hashApiKey(normalized));
    if (key && isStaleUsage(key.lastUsedAt)) {
      await this.apiKeyRepository.touchLastUsed(key.id);
    }
    return key;
  }

  /** Resolves the machine identity (project + role) behind a bearer token, for the API key auth path. */
  async authenticate(token: string): Promise<AuthenticatedApiKey | null> {
    const key = await this.resolveApiKey(token);
    if (!key) {
      return null;
    }

    const role = key.roleId ? await this.roleRepository?.findById(key.roleId) : null;

    // a project key whose role is gone or was moved has no permissions left, so it must not authenticate
    if (key.projectId && (!role || role.scope !== 'project' || role.projectId !== key.projectId)) {
      return null;
    }

    // an mcp key acts as its user: a missing, disabled or still invited user leaves it useless
    if (key.audience === 'mcp') {
      const user = key.userId ? await this.userLookup?.findById(key.userId) : null;
      if (!user || user.disabled || user.status !== 'active') {
        return null;
      }
    }

    let organizationId: string | null = role?.project?.organization?.id ?? null;
    if (key.projectId && !organizationId && this.projectLookup) {
      const project = await this.projectLookup.getProject(key.projectId).catch(() => null);
      organizationId = project?.organization?.id ?? null;
    }

    return {
      id: key.id,
      name: key.name,
      keyPrefix: key.keyPrefix,
      projectId: key.projectId,
      organizationId,
      userId: key.userId,
      role: role ? (role.toJson() as SessionRole) : null,
      audience: key.audience,
      oauth: Boolean(key.oauthClientId),
    };
  }

  async createApiKey(
    userId: string,
    name: string,
    expiresAt: string | null,
    audience: 'api' | 'mcp' = 'api',
  ): Promise<{ token: string; key: ApiKeyView }> {
    return this.persist({
      audience,
      userId,
      projectId: null,
      roleId: null,
      createdByUserId: userId,
      name,
      expiresAt,
    });
  }

  /** Creates a project-scoped server key. `roleId` must be a role belonging to `projectId`. */
  async createProjectApiKey(input: {
    projectId: string;
    roleId: string;
    name: string;
    expiresAt: string | null;
    createdByUserId: string;
  }): Promise<{ token: string; key: ApiKeyView }> {
    await this.assertRoleBelongsToProject(input.roleId, input.projectId);

    return this.persist({
      userId: null,
      projectId: input.projectId,
      roleId: input.roleId,
      createdByUserId: input.createdByUserId,
      name: input.name,
      expiresAt: input.expiresAt,
    });
  }

  /**
   * Creates the key behind an OAuth grant (ADR 0006): a personal `mcp` key with a short life and a
   * refresh token (only its hash is stored). Goes through `persist`, so `api_key.created` is
   * published like for any key.
   */
  async createOAuthApiKey(input: {
    userId: string;
    oauthClientId: string;
    name: string;
    expiresAt: string;
    refreshExpiresAt: string;
  }): Promise<OAuthKeyResult> {
    const { refreshToken, refreshHash } = generateRefreshToken();
    const { token, key } = await this.persist({
      audience: 'mcp',
      userId: input.userId,
      projectId: null,
      roleId: null,
      createdByUserId: input.userId,
      name: input.name,
      expiresAt: input.expiresAt,
      oauth: {
        clientId: input.oauthClientId,
        refreshHash,
        refreshExpiresAt: input.refreshExpiresAt,
      },
    });
    return { token, refreshToken, key };
  }

  /** The OAuth key a refresh token belongs to, whatever its state (revoked, expired…). */
  async findOAuthKeyByRefreshToken(refreshToken: string): Promise<ApiKeyView | null> {
    const normalized = refreshToken.trim();
    if (!normalized.startsWith(REFRESH_PREFIX)) return null;
    const key = await this.apiKeyRepository.findByRefreshHash(hashApiKey(normalized));
    return key?.oauthClientId ? key : null;
  }

  /**
   * Rotates both tokens of an OAuth key in a single write: the previous access and refresh tokens
   * stop working at once. The sliding refresh window restarts.
   */
  async rotateOAuthKey(
    existing: ApiKeyView,
    input: { expiresAt: string; refreshExpiresAt: string },
  ): Promise<OAuthKeyResult> {
    if (!existing.oauthClientId) throw new Error('Not an OAuth key');
    const { token, keyPrefix, keyHash } = generateToken();
    const { refreshToken, refreshHash } = generateRefreshToken();

    await this.apiKeyRepository.updateKeyMaterial(existing.id, {
      keyPrefix,
      keyHash,
      expiresAt: input.expiresAt,
      refreshHash,
      refreshExpiresAt: input.refreshExpiresAt,
    });

    return {
      token,
      refreshToken,
      key: {
        ...existing,
        keyPrefix: keyPrefix.slice(0, 6),
        expiresAt: input.expiresAt,
        refreshExpiresAt: input.refreshExpiresAt,
        lastUsedAt: null,
        revokedAt: null,
      },
    };
  }

  /**
   * RFC 7009: revokes the OAuth key an access or refresh token belongs to. Unknown tokens, manual
   * keys and keys already revoked are ignored, so the caller can always answer 200.
   */
  async revokeOAuthToken(token: string): Promise<void> {
    const normalized = token.trim();
    const key = normalized.startsWith(REFRESH_PREFIX)
      ? await this.apiKeyRepository.findByRefreshHash(hashApiKey(normalized))
      : await this.apiKeyRepository.findByHashAny(hashApiKey(normalized));
    if (!key?.oauthClientId || key.revokedAt) return;

    await this.apiKeyRepository.revokeAny(key.id);
    await this.publishKeyEvent('api_key.revoked', key);
  }

  async revokeApiKey(userId: string, keyId: string): Promise<void> {
    const existing = await this.apiKeyRepository.findById(userId, keyId);

    if (!existing || existing.projectId) {
      throw new Error('API key not found');
    }

    if (existing.revokedAt) {
      throw new Error('API key is already revoked');
    }

    await this.apiKeyRepository.revoke(userId, keyId);
    await this.publishKeyEvent('api_key.revoked', existing);
  }

  async revokeProjectApiKey(projectId: string, keyId: string): Promise<void> {
    const existing = await this.findProjectKey(projectId, keyId);

    if (existing.revokedAt) {
      throw new Error('API key is already revoked');
    }

    await this.apiKeyRepository.revokeAny(keyId);
    await this.publishKeyEvent('api_key.revoked', existing);
  }

  /** The key and its hash never leave this service: events only carry the public prefix. */
  private async publishKeyEvent(
    type: 'api_key.created' | 'api_key.revoked',
    key: Pick<ApiKeyView, 'id' | 'name' | 'keyPrefix' | 'projectId' | 'userId'>,
  ): Promise<void> {
    await publishAfterWrite(
      this.events,
      log,
      type,
      {
        apiKeyId: key.id,
        name: key.name,
        keyPrefix: key.keyPrefix,
        projectId: key.projectId,
        userId: key.userId,
      },
      async () => (key.projectId ? resolveProjectScope(key.projectId, this.projectLookup) : {}),
    );
  }

  async regenerateApiKey(
    userId: string,
    keyId: string,
  ): Promise<{ token: string; key: ApiKeyView }> {
    const existing = await this.apiKeyRepository.findById(userId, keyId);

    if (!existing || existing.projectId) {
      throw new Error('API key not found');
    }

    if (existing.revokedAt) {
      throw new Error('API key is revoked');
    }

    // an OAuth key is renewed by its refresh token; its owner can only revoke it
    if (existing.oauthClientId) {
      throw new Error('OAuth keys cannot be regenerated');
    }

    return this.rotate(existing);
  }

  async regenerateProjectApiKey(
    projectId: string,
    keyId: string,
  ): Promise<{ token: string; key: ApiKeyView }> {
    const existing = await this.findProjectKey(projectId, keyId);

    if (existing.revokedAt) {
      throw new Error('API key is revoked');
    }

    return this.rotate(existing);
  }

  private async findProjectKey(projectId: string, keyId: string): Promise<ApiKeyView> {
    const existing = await this.apiKeyRepository.findByIdAny(keyId);

    if (!existing || existing.projectId !== projectId) {
      throw new Error('API key not found');
    }

    return existing;
  }

  private async assertRoleBelongsToProject(roleId: string, projectId: string): Promise<void> {
    if (!roleId.trim()) {
      throw new Error('A project role is required');
    }

    const role = await this.roleRepository?.findById(roleId);
    if (!role || role.scope !== 'project' || role.projectId !== projectId) {
      throw new Error('The selected role does not belong to this project');
    }
  }

  private async persist(input: {
    userId: string | null;
    projectId: string | null;
    roleId: string | null;
    createdByUserId: string | null;
    name: string;
    expiresAt: string | null;
    audience?: 'api' | 'mcp';
    oauth?: { clientId: string; refreshHash: string; refreshExpiresAt: string };
  }): Promise<{ token: string; key: ApiKeyView }> {
    const name = input.name.trim();
    if (!name) {
      throw new Error('Key name is required');
    }

    if (Boolean(input.userId) === Boolean(input.projectId)) {
      throw new Error('An API key must belong to either a user or a project');
    }

    const id = crypto.randomUUID();
    const { token, keyPrefix, keyHash } = generateToken();

    await this.apiKeyRepository.create({
      id,
      userId: input.userId,
      projectId: input.projectId,
      roleId: input.roleId,
      createdByUserId: input.createdByUserId,
      name,
      keyPrefix,
      keyHash,
      expiresAt: input.expiresAt,
      audience: input.audience ?? 'api',
      ...(input.oauth
        ? {
            oauthClientId: input.oauth.clientId,
            refreshHash: input.oauth.refreshHash,
            refreshExpiresAt: input.oauth.refreshExpiresAt,
          }
        : {}),
    });

    await this.publishKeyEvent('api_key.created', {
      id,
      name,
      keyPrefix,
      projectId: input.projectId,
      userId: input.userId,
    });

    return {
      token,
      key: {
        id,
        name,
        keyPrefix,
        userId: input.userId,
        projectId: input.projectId,
        roleId: input.roleId,
        createdByUserId: input.createdByUserId,
        expiresAt: input.expiresAt,
        lastUsedAt: null,
        revokedAt: null,
        audience: input.audience ?? 'api',
        oauthClientId: input.oauth?.clientId ?? null,
        refreshExpiresAt: input.oauth?.refreshExpiresAt ?? null,
        createdAt: new Date().toISOString(),
      },
    };
  }

  private async rotate(existing: ApiKeyView): Promise<{ token: string; key: ApiKeyView }> {
    const { token, keyPrefix, keyHash } = generateToken();

    await this.apiKeyRepository.updateKeyMaterial(existing.id, {
      keyPrefix,
      keyHash,
      expiresAt: existing.expiresAt,
    });

    return {
      token,
      key: { ...existing, keyPrefix, lastUsedAt: null, revokedAt: null },
    };
  }
}
