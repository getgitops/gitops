import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiKeysService, LAST_USED_REFRESH_MS } from './apikeys.service';
import { RecordingEventBus } from '#lib/server/events/testing';
import type { ApiKeyView } from '../domain/entities';

function apiKey(overrides: Partial<ApiKeyView> = {}): ApiKeyView {
  return {
    id: 'key-1',
    name: 'Deploy',
    keyPrefix: 'gvs_121212',
    userId: 'user-1',
    projectId: null,
    roleId: null,
    createdByUserId: 'user-1',
    expiresAt: null,
    lastUsedAt: null,
    revokedAt: null,
    audience: 'api',
    createdAt: '2026-08-18T00:00:00.000Z',
    ...overrides,
  };
}

function projectRole(overrides: Record<string, unknown> = {}) {
  const role = {
    id: 'role-1',
    name: 'Project Developer',
    slug: 'project-developer',
    scope: 'project',
    organizationId: null,
    projectId: 'project-1',
    project: null,
    permissions: ['project:codereport:reports:create'],
    ...overrides,
  };
  return { ...role, toJson: () => role };
}

function createRepositoryMock(): any {
  return {
    listByUser: vi.fn(),
    listByProject: vi.fn(),
    findValidByHash: vi.fn(),
    create: vi.fn(),
    findById: vi.fn(),
    findByIdAny: vi.fn(),
    revoke: vi.fn(),
    revokeAny: vi.fn(),
    touchLastUsed: vi.fn(),
    updateKeyMaterial: vi.fn(),
  };
}

function createRoleRepositoryMock(role: unknown = projectRole()): any {
  return { findById: vi.fn(async () => role) };
}

describe('ApiKeysService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('lists keys through the repository', async () => {
    const repository = createRepositoryMock();
    const keys = [apiKey()];
    repository.listByUser.mockImplementation(async () => keys);

    const service = new ApiKeysService(repository);

    await expect(service.listActiveApiKeys('user-1')).resolves.toEqual(keys);
    expect(repository.listByUser).toHaveBeenCalledWith('user-1');
  });

  it('validates an active api key token', async () => {
    const repository = createRepositoryMock();
    repository.findValidByHash.mockImplementation(async () => apiKey());

    const service = new ApiKeysService(repository);

    await expect(service.validateApiKey('gvs_121212')).resolves.toBe(true);
    expect(repository.findValidByHash).toHaveBeenCalledWith(expect.any(String));
  });

  it('rejects tokens that are empty or not gitops tokens', async () => {
    const repository = createRepositoryMock();
    const service = new ApiKeysService(repository);

    await expect(service.validateApiKey('   ')).resolves.toBe(false);
    await expect(service.validateApiKey('some-other-token')).resolves.toBe(false);
    expect(repository.findValidByHash).not.toHaveBeenCalled();
  });

  it('returns false when the token does not map to an active key', async () => {
    const repository = createRepositoryMock();
    repository.findValidByHash.mockImplementation(async () => null);

    const service = new ApiKeysService(repository);

    await expect(service.validateApiKey('gvs_missing')).resolves.toBe(false);
  });

  it('records the usage of a resolved key', async () => {
    const repository = createRepositoryMock();
    repository.findValidByHash.mockImplementation(async () => apiKey());

    const service = new ApiKeysService(repository);
    await service.resolveApiKey('gvs_121212');

    expect(repository.touchLastUsed).toHaveBeenCalledWith('key-1');
  });

  it('does not rewrite lastUsedAt of a key used moments ago, but does once it is stale', async () => {
    const recent = new Date(Date.now() - 60_000).toISOString();
    const stale = new Date(Date.now() - LAST_USED_REFRESH_MS - 1_000).toISOString();
    const repository = createRepositoryMock();
    const service = new ApiKeysService(repository);

    repository.findValidByHash.mockImplementation(async () => apiKey({ lastUsedAt: recent }));
    await service.resolveApiKey('gvs_121212');
    await service.resolveApiKey('gvs_121212');
    expect(repository.touchLastUsed).not.toHaveBeenCalled();

    repository.findValidByHash.mockImplementation(async () => apiKey({ lastUsedAt: stale }));
    await service.resolveApiKey('gvs_121212');
    expect(repository.touchLastUsed).toHaveBeenCalledTimes(1);
  });

  it('creates a user key with a hashed token and no project scope', async () => {
    const repository = createRepositoryMock();
    const service = new ApiKeysService(repository);

    const result = await service.createApiKey('user-1', 'Deploy', '2026-12-31T00:00:00.000Z');

    expect(result.token.startsWith('gvs_')).toBe(true);
    expect(repository.create).toHaveBeenCalledWith({
      id: expect.any(String),
      userId: 'user-1',
      projectId: null,
      roleId: null,
      createdByUserId: 'user-1',
      name: 'Deploy',
      keyPrefix: result.token.slice(0, 10),
      keyHash: expect.any(String),
      expiresAt: '2026-12-31T00:00:00.000Z',
      audience: 'api',
    });
  });

  it('creates a project key bound to a project role and no user', async () => {
    const repository = createRepositoryMock();
    const service = new ApiKeysService(repository, createRoleRepositoryMock());

    const result = await service.createProjectApiKey({
      projectId: 'project-1',
      roleId: 'role-1',
      name: 'CI pipeline',
      expiresAt: null,
      createdByUserId: 'user-1',
    });

    expect(repository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: null,
        projectId: 'project-1',
        roleId: 'role-1',
        createdByUserId: 'user-1',
      }),
    );
    expect(result.key.userId).toBeNull();
  });

  it('rejects a project key whose role belongs to another project', async () => {
    const repository = createRepositoryMock();
    const service = new ApiKeysService(
      repository,
      createRoleRepositoryMock(projectRole({ projectId: 'project-2' })),
    );

    await expect(
      service.createProjectApiKey({
        projectId: 'project-1',
        roleId: 'role-1',
        name: 'CI pipeline',
        expiresAt: null,
        createdByUserId: 'user-1',
      }),
    ).rejects.toThrow('The selected role does not belong to this project');
    expect(repository.create).not.toHaveBeenCalled();
  });

  it('creates an mcp key as a personal key and returns its audience', async () => {
    const repository = createRepositoryMock();
    const service = new ApiKeysService(repository);

    const { key } = await service.createApiKey('user-1', 'Claude Code', null, 'mcp');

    expect(repository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        projectId: null,
        roleId: null,
        audience: 'mcp',
      }),
    );
    expect(key.audience).toBe('mcp');
  });

  it('never gives a project key the mcp audience', async () => {
    const repository = createRepositoryMock();
    const service = new ApiKeysService(repository, createRoleRepositoryMock());

    const { key } = await service.createProjectApiKey({
      projectId: 'project-1',
      roleId: 'role-1',
      name: 'CI',
      expiresAt: null,
      createdByUserId: 'user-1',
    });

    expect(key.audience).toBe('api');
    expect(repository.create).toHaveBeenCalledWith(expect.objectContaining({ audience: 'api' }));
  });

  it('authenticate returns the audience of the key', async () => {
    const repository = createRepositoryMock();
    const service = new ApiKeysService(repository, undefined, undefined, undefined, {
      findById: async () => ({ disabled: false, status: 'active' }),
    });

    repository.findValidByHash.mockImplementation(async () => apiKey({ audience: 'mcp' }));
    await expect(service.authenticate('gvs_121212')).resolves.toMatchObject({
      userId: 'user-1',
      projectId: null,
      role: null,
      audience: 'mcp',
    });

    repository.findValidByHash.mockImplementation(async () => apiKey());
    await expect(service.authenticate('gvs_121212')).resolves.toMatchObject({ audience: 'api' });
  });

  it.each([
    ['disabled', { disabled: true, status: 'active' }],
    ['invited', { disabled: false, status: 'invited' }],
    ['missing', null],
  ])('does not authenticate an mcp key of a %s user', async (_label, user) => {
    const repository = createRepositoryMock();
    repository.findValidByHash.mockImplementation(async () => apiKey({ audience: 'mcp' }));
    const service = new ApiKeysService(repository, undefined, undefined, undefined, {
      findById: async () => user,
    });

    await expect(service.authenticate('gvs_121212')).resolves.toBeNull();
  });

  it('authenticates an mcp key of an active user', async () => {
    const repository = createRepositoryMock();
    repository.findValidByHash.mockImplementation(async () => apiKey({ audience: 'mcp' }));
    const service = new ApiKeysService(repository, undefined, undefined, undefined, {
      findById: async () => ({ disabled: false, status: 'active' }),
    });

    await expect(service.authenticate('gvs_121212')).resolves.toMatchObject({ audience: 'mcp' });
  });

  it('keeps the audience when regenerating a key', async () => {
    const repository = createRepositoryMock();
    repository.findById.mockImplementation(async () => apiKey({ audience: 'mcp' }));
    const service = new ApiKeysService(repository);

    const { key } = await service.regenerateApiKey('user-1', 'key-1');

    expect(key.audience).toBe('mcp');
    expect(repository.updateKeyMaterial).toHaveBeenCalledWith(
      'key-1',
      expect.not.objectContaining({ audience: expect.anything() }),
    );
  });

  it('authenticates a project key into a project + role identity', async () => {
    const repository = createRepositoryMock();
    repository.findValidByHash.mockImplementation(async () =>
      apiKey({ userId: null, projectId: 'project-1', roleId: 'role-1' }),
    );
    const projectLookup = {
      getProject: vi.fn(async () => ({ id: 'project-1', organization: { id: 'org-1' } })),
    };

    const service = new ApiKeysService(repository, createRoleRepositoryMock(), projectLookup);
    const identity = await service.authenticate('gvs_121212');

    expect(identity).toMatchObject({
      id: 'key-1',
      projectId: 'project-1',
      organizationId: 'org-1',
      userId: null,
    });
    expect(identity?.role?.slug).toBe('project-developer');
  });

  it('does not authenticate a project key whose role no longer belongs to the project', async () => {
    const repository = createRepositoryMock();
    repository.findValidByHash.mockImplementation(async () =>
      apiKey({ userId: null, projectId: 'project-1', roleId: 'role-1' }),
    );

    const service = new ApiKeysService(
      repository,
      createRoleRepositoryMock(projectRole({ projectId: 'project-2' })),
    );

    await expect(service.authenticate('gvs_121212')).resolves.toBeNull();
  });

  it('does not authenticate a revoked or expired key', async () => {
    const repository = createRepositoryMock();
    repository.findValidByHash.mockImplementation(async () => null);

    const service = new ApiKeysService(repository, createRoleRepositoryMock());

    await expect(service.authenticate('gvs_121212')).resolves.toBeNull();
  });

  it('revokes an active key and rejects already revoked keys', async () => {
    const repository = createRepositoryMock();
    repository.findById
      .mockImplementationOnce(async () => apiKey())
      .mockImplementationOnce(async () => apiKey({ revokedAt: '2026-08-18T00:10:00.000Z' }));

    const service = new ApiKeysService(repository);

    await service.revokeApiKey('user-1', 'key-1');
    await expect(service.revokeApiKey('user-1', 'key-1')).rejects.toThrow(
      'API key is already revoked',
    );
    expect(repository.revoke).toHaveBeenCalledTimes(1);
  });

  it('revokes a project key only from its own project', async () => {
    const repository = createRepositoryMock();
    repository.findByIdAny.mockImplementation(async () =>
      apiKey({ userId: null, projectId: 'project-1', roleId: 'role-1' }),
    );

    const service = new ApiKeysService(repository);

    await expect(service.revokeProjectApiKey('project-2', 'key-1')).rejects.toThrow(
      'API key not found',
    );
    await service.revokeProjectApiKey('project-1', 'key-1');
    expect(repository.revokeAny).toHaveBeenCalledWith('key-1');
  });

  it('rotates the same record instead of creating a new one', async () => {
    const repository = createRepositoryMock();
    repository.findById.mockImplementation(async () =>
      apiKey({ expiresAt: '2026-12-31T00:00:00.000Z' }),
    );

    const service = new ApiKeysService(repository);
    const result = await service.regenerateApiKey('user-1', 'key-1');

    expect(repository.updateKeyMaterial).toHaveBeenCalledWith('key-1', {
      keyPrefix: result.token.slice(0, 10),
      keyHash: expect.any(String),
      expiresAt: '2026-12-31T00:00:00.000Z',
    });
    expect(repository.create).not.toHaveBeenCalled();
    expect(result.key).toMatchObject({
      id: 'key-1',
      keyPrefix: result.token.slice(0, 10),
      lastUsedAt: null,
      revokedAt: null,
    });
  });

  it('rotates a project key and keeps its role', async () => {
    const repository = createRepositoryMock();
    repository.findByIdAny.mockImplementation(async () =>
      apiKey({ userId: null, projectId: 'project-1', roleId: 'role-1' }),
    );

    const service = new ApiKeysService(repository);
    const result = await service.regenerateProjectApiKey('project-1', 'key-1');

    expect(result.key.roleId).toBe('role-1');
    expect(repository.updateKeyMaterial).toHaveBeenCalledWith('key-1', expect.any(Object));
  });

  it('does not rotate revoked keys', async () => {
    const repository = createRepositoryMock();
    repository.findById.mockImplementation(async () =>
      apiKey({ revokedAt: '2026-08-18T00:10:00.000Z' }),
    );

    const service = new ApiKeysService(repository);

    await expect(service.regenerateApiKey('user-1', 'key-1')).rejects.toThrow('API key is revoked');
    expect(repository.updateKeyMaterial).not.toHaveBeenCalled();
  });
});

describe('ApiKeysService events', () => {
  const projectLookup = {
    getProject: async () => ({ id: 'project-1', organization: { id: 'org-1' } }),
  };

  it('publishes api_key.created for a project key with the prefix but never the key', async () => {
    const repository = createRepositoryMock();
    const events = new RecordingEventBus();
    const service = new ApiKeysService(
      repository,
      createRoleRepositoryMock(),
      projectLookup,
      events,
    );

    const { token, key } = await service.createProjectApiKey({
      projectId: 'project-1',
      roleId: 'role-1',
      name: 'CI pipeline',
      expiresAt: null,
      createdByUserId: 'user-1',
    });

    expect(events.types()).toEqual(['api_key.created']);
    const [event] = events.ofType('api_key.created');
    expect(event.payload).toEqual({
      apiKeyId: key.id,
      name: 'CI pipeline',
      keyPrefix: token.slice(0, 10),
      projectId: 'project-1',
      userId: null,
    });
    expect(event.scope).toEqual({ organizationId: 'org-1', projectId: 'project-1' });

    const serialized = JSON.stringify(events.events);
    expect(serialized).not.toContain(token);
    expect(serialized).not.toContain(repository.create.mock.calls[0][0].keyHash);
  });

  it('publishes api_key.created for a personal key without a project scope', async () => {
    const events = new RecordingEventBus();
    const service = new ApiKeysService(createRepositoryMock(), undefined, undefined, events);

    await service.createApiKey('user-1', 'Laptop', null);

    expect(events.ofType('api_key.created')[0]).toMatchObject({
      payload: { name: 'Laptop', projectId: null, userId: 'user-1' },
      scope: {},
    });
  });

  it('publishes api_key.revoked for personal and project keys', async () => {
    const repository = createRepositoryMock();
    repository.findById.mockImplementation(async () => apiKey());
    repository.findByIdAny.mockImplementation(async () =>
      apiKey({ id: 'key-2', name: 'CI', userId: null, projectId: 'project-1' }),
    );
    const events = new RecordingEventBus();
    const service = new ApiKeysService(repository, undefined, projectLookup, events);

    await service.revokeApiKey('user-1', 'key-1');
    await service.revokeProjectApiKey('project-1', 'key-2');

    expect(events.ofType('api_key.revoked').map((event) => event.payload.apiKeyId)).toEqual([
      'key-1',
      'key-2',
    ]);
    expect(events.ofType('api_key.revoked')[1].scope.projectId).toBe('project-1');
  });

  it('publishes nothing when creation or revocation is rejected', async () => {
    const repository = createRepositoryMock();
    repository.findById.mockImplementation(async () => apiKey({ revokedAt: '2026-01-01' }));
    repository.create.mockImplementation(async () => {
      throw new Error('GitDB write failed');
    });
    const events = new RecordingEventBus();
    const service = new ApiKeysService(repository, undefined, undefined, events);

    await expect(service.createApiKey('user-1', '  ', null)).rejects.toThrow();
    await expect(service.createApiKey('user-1', 'Laptop', null)).rejects.toThrow();
    await expect(service.revokeApiKey('user-1', 'key-1')).rejects.toThrow(/already revoked/);

    expect(events.events).toEqual([]);
  });
});
