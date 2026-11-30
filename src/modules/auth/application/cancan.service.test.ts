import { beforeEach, describe, expect, it } from 'vitest';
import { CanCanService } from './cancan.service';
import { RoleDomain } from '../domain/role.domain';
import { UserDomain } from '../domain/user.domain';
import { UserAccessDomain } from '../domain/user-access.domain';

function role(input: { id: string; slug: string; permissions?: string[]; scope?: string }) {
  return new RoleDomain({
    id: input.id,
    slug: input.slug,
    name: input.slug,
    scope: input.scope ?? 'cluster',
    permissions: input.permissions ?? [],
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
  });
}

function user(input: { id: string; role: RoleDomain | null }) {
  return new UserDomain({
    id: input.id,
    username: input.id,
    email: null,
    password: 'hashed',
    role: input.role,
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
  });
}

function access(input: {
  id: string;
  userId: string;
  role: RoleDomain;
  scope: 'organization' | 'project';
  organizationId?: string;
  projectId?: string;
  project?: { id: string; organizationId: string };
}) {
  return new UserAccessDomain({
    id: input.id,
    userId: input.userId,
    roleId: input.role.id,
    role: input.role,
    scope: input.scope,
    organizationId: input.organizationId,
    projectId: input.projectId,
    project: input.project
      ? {
          id: input.project.id,
          name: input.project.id,
          slug: input.project.id,
          organization: { id: input.project.organizationId, name: '', slug: '' },
        }
      : undefined,
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
  });
}

class FakeUserRepository {
  rows = new Map<string, UserDomain>();

  async findById(id: string) {
    return this.rows.get(id) ?? null;
  }
}

class FakeUserAccessRepository {
  rows: UserAccessDomain[] = [];

  async findByUserId(userId: string) {
    return this.rows.filter((entry) => entry.userId === userId);
  }
}

class FakeProjectLookup {
  organizationsByProjectId = new Map<string, string>();

  async getProject(id: string) {
    const organizationId = this.organizationsByProjectId.get(id);
    return organizationId ? { id, organization: { id: organizationId } } : null;
  }
}

describe('CanCanService', () => {
  let userRepository: FakeUserRepository;
  let userAccessRepository: FakeUserAccessRepository;
  let projectLookup: FakeProjectLookup;
  let service: CanCanService;

  beforeEach(() => {
    userRepository = new FakeUserRepository();
    userAccessRepository = new FakeUserAccessRepository();
    projectLookup = new FakeProjectLookup();
    service = new CanCanService(userRepository, userAccessRepository, projectLookup);
  });

  it('matches canonical grants and resource:all shortcuts', () => {
    expect(CanCanService.hasPermission([], 'project:vault:secrets:read')).toBe(false);
    expect(CanCanService.hasPermission(null, 'project:vault:secrets:read')).toBe(false);
    expect(CanCanService.hasPermission(undefined, 'project:vault:secrets:read')).toBe(false);
    expect(
      CanCanService.hasPermission(['project:vault:secrets:read'], 'project:vault:secrets:read'),
    ).toBe(true);
    expect(
      CanCanService.hasPermission(['project:vault:secrets:read'], 'project:vault:secrets:delete'),
    ).toBe(false);
    expect(
      CanCanService.hasPermission(['project:vault:secrets:all'], 'project:vault:secrets:delete'),
    ).toBe(true);
    expect(
      CanCanService.hasPermission(['project:vault:secrets:all'], 'project:codereport:reports:read'),
    ).toBe(false);
    expect(
      CanCanService.hasPermission(['project:server-keys:all'], 'project:server-keys:read'),
    ).toBe(true);
    expect(CanCanService.hasPermission(['project:server-keys:read'], 'project:roles:read')).toBe(
      false,
    );
  });

  it('upgrades legacy scope-less grants when a role is loaded', () => {
    const legacy = role({
      id: 'legacy',
      slug: 'legacy',
      scope: 'project',
      permissions: ['vault:secrets:read', 'project:all'],
    });

    expect(legacy.permissions).toEqual(['project:vault:secrets:read', 'project:project:all']);
  });

  it('authorizes an api key only inside its own project', async () => {
    const apiKey = {
      projectId: 'kettu',
      role: role({
        id: 'role-1',
        slug: 'project-developer',
        scope: 'project',
        permissions: ['project:codereport:reports:create'],
      }),
    };

    await expect(
      service.canApiKey(apiKey, 'project:codereport:reports:create', {
        scope: 'project',
        projectId: 'kettu',
      }),
    ).resolves.toBe(true);
    await expect(
      service.canApiKey(apiKey, 'project:codereport:reports:create', {
        scope: 'project',
        projectId: 'other',
      }),
    ).resolves.toBe(false);
    await expect(
      service.canApiKey(apiKey, 'cluster:settings:read', { scope: 'cluster' }),
    ).resolves.toBe(false);
    await expect(
      service.canApiKey(apiKey, 'project:roles:delete', { scope: 'project', projectId: 'kettu' }),
    ).resolves.toBe(false);
    await expect(
      service.canApiKey(null, 'project:codereport:reports:create', {
        scope: 'project',
        projectId: 'kettu',
      }),
    ).resolves.toBe(false);
  });

  it('matches an N-segment wildcard grant against a narrower same-resource check', () => {
    expect(
      CanCanService.hasPermission(['organization:projects:all'], 'organization:projects:read'),
    ).toBe(true);
    expect(
      CanCanService.hasPermission(['project:vault:secrets:all'], 'project:vault:secrets:read'),
    ).toBe(true);
    expect(
      CanCanService.hasPermission(['organization:projects:all'], 'organization:users:read'),
    ).toBe(false);
    expect(
      CanCanService.hasPermission(['organization:projects:read'], 'organization:projects:all'),
    ).toBe(false);
  });

  it('allows a cluster admin without organization or project access rows', async () => {
    userRepository.rows.set(
      'jose',
      user({ id: 'jose', role: role({ id: 'admin', slug: 'admin' }) }),
    );

    await expect(
      service.can('jose', 'project:project:delete', { scope: 'project', projectId: 'kettu' }),
    ).resolves.toBe(true);
  });

  it('allows an organization role inside that organization', async () => {
    userRepository.rows.set('jose', user({ id: 'jose', role: null }));
    userAccessRepository.rows.push(
      access({
        id: 'access-1',
        userId: 'jose',
        scope: 'organization',
        organizationId: 'gitops',
        role: role({
          id: 'developer',
          slug: 'developer',
          scope: 'organization',
          permissions: ['organization:projects:read'],
        }),
      }),
    );

    await expect(
      service.can('jose', 'organization:projects:read', {
        scope: 'organization',
        organizationId: 'gitops',
      }),
    ).resolves.toBe(true);
    await expect(
      service.can('jose', 'organization:projects:read', {
        scope: 'organization',
        organizationId: 'other',
      }),
    ).resolves.toBe(false);
  });

  it('inherits organization access for projects in that organization', async () => {
    userRepository.rows.set('jose', user({ id: 'jose', role: null }));
    projectLookup.organizationsByProjectId.set('kettu', 'gitops');
    userAccessRepository.rows.push(
      access({
        id: 'access-1',
        userId: 'jose',
        scope: 'organization',
        organizationId: 'gitops',
        role: role({
          id: 'developer',
          slug: 'developer',
          scope: 'organization',
          permissions: ['organization:projects:read'],
        }),
      }),
    );

    await expect(
      service.can('jose', 'organization:projects:read', {
        scope: 'project',
        projectId: 'kettu',
      }),
    ).resolves.toBe(true);
  });

  it('allows a project-specific admin role only for that project', async () => {
    userRepository.rows.set('jose', user({ id: 'jose', role: null }));
    userAccessRepository.rows.push(
      access({
        id: 'access-1',
        userId: 'jose',
        scope: 'project',
        projectId: 'kettu',
        role: role({ id: 'project-admin', slug: 'project-admin', scope: 'project' }),
      }),
    );

    await expect(
      service.can('jose', 'project:project:delete', { scope: 'project', projectId: 'kettu' }),
    ).resolves.toBe(true);
    await expect(
      service.can('jose', 'project:project:delete', { scope: 'project', projectId: 'other' }),
    ).resolves.toBe(false);
  });

  it('denies scoped access when the user has no matching access row', async () => {
    userRepository.rows.set(
      'jose',
      user({
        id: 'jose',
        role: role({
          id: 'cluster-user',
          slug: 'cluster-user',
          permissions: ['cluster:projects:read'],
        }),
      }),
    );

    await expect(
      service.can('jose', 'cluster:projects:read', {
        scope: 'organization',
        organizationId: 'gitops',
      }),
    ).resolves.toBe(false);
    await expect(service.can('jose', 'cluster:projects:read', { scope: 'cluster' })).resolves.toBe(
      true,
    );
  });

  describe('mcp api keys', () => {
    const projectAdmin = () =>
      role({
        id: 'project-admin',
        slug: 'project-admin',
        scope: 'project',
        permissions: ['project:project:all', 'project:vault:secrets:all'],
      });
    const mcpKey = (userId: string | null = 'jose') => ({
      projectId: null,
      userId,
      role: null,
      audience: 'mcp' as const,
    });

    it('resolves the permissions of its user per organization and project', async () => {
      userRepository.rows.set('jose', user({ id: 'jose', role: null }));
      projectLookup.organizationsByProjectId.set('kettu', 'gitops');
      userAccessRepository.rows.push(
        access({
          id: 'a1',
          userId: 'jose',
          scope: 'organization',
          organizationId: 'gitops',
          role: role({
            id: 'viewer',
            slug: 'viewer',
            scope: 'organization',
            permissions: ['organization:projects:read'],
          }),
        }),
        access({
          id: 'a2',
          userId: 'jose',
          scope: 'project',
          projectId: 'billing',
          role: projectAdmin(),
        }),
      );

      await expect(
        service.canApiKey(mcpKey(), 'organization:projects:read', {
          scope: 'organization',
          organizationId: 'gitops',
        }),
      ).resolves.toBe(true);
      await expect(
        service.canApiKey(mcpKey(), 'organization:projects:read', {
          scope: 'organization',
          organizationId: 'other',
        }),
      ).resolves.toBe(false);
      // an organization role carries organization:projects:read into the project
      await expect(
        service.canApiKey(mcpKey(), 'project:project:read', {
          scope: 'project',
          projectId: 'kettu',
        }),
      ).resolves.toBe(true);
      await expect(
        service.canApiKey(mcpKey(), 'project:project:delete', {
          scope: 'project',
          projectId: 'billing',
        }),
      ).resolves.toBe(true);
      await expect(
        service.canApiKey(mcpKey(), 'project:project:delete', {
          scope: 'project',
          projectId: 'kettu',
        }),
      ).resolves.toBe(false);
    });

    it('lets a cluster admin key act everywhere except in the vault', async () => {
      userRepository.rows.set(
        'root',
        user({ id: 'root', role: role({ id: 'admin', slug: 'admin' }) }),
      );
      await expect(
        service.canApiKey(mcpKey('root'), 'project:project:delete', {
          scope: 'project',
          projectId: 'kettu',
        }),
      ).resolves.toBe(true);
      await expect(
        service.canApiKey(mcpKey('root'), 'project:vault:secrets:read', {
          scope: 'project',
          projectId: 'kettu',
        }),
      ).resolves.toBe(false);
    });

    it('denies vault permissions even to a Project Admin', async () => {
      userRepository.rows.set('jose', user({ id: 'jose', role: null }));
      userAccessRepository.rows.push(
        access({
          id: 'a1',
          userId: 'jose',
          scope: 'project',
          projectId: 'kettu',
          role: projectAdmin(),
        }),
      );
      const context = { scope: 'project' as const, projectId: 'kettu' };

      await expect(service.can('jose', 'project:vault:secrets:read', context)).resolves.toBe(true);
      await expect(
        service.canApiKey(mcpKey(), 'project:vault:secrets:read', context),
      ).resolves.toBe(false);
      await expect(
        service.canApiKey(mcpKey(), 'project:vault:environments:read', context),
      ).resolves.toBe(false);
      await expect(
        service.canApiKey(mcpKey(), 'organization:vault:secrets:read', {
          scope: 'organization',
          organizationId: 'gitops',
        }),
      ).resolves.toBe(false);
    });

    it('denies a disabled or still invited user', async () => {
      const context = { scope: 'project' as const, projectId: 'kettu' };
      const admin = role({ id: 'admin', slug: 'admin' });
      const disabled = user({ id: 'off', role: admin });
      disabled.disabled = true;
      const invited = user({ id: 'inv', role: admin });
      invited.status = 'invited';
      userRepository.rows.set('off', disabled);
      userRepository.rows.set('inv', invited);

      await expect(service.canApiKey(mcpKey('off'), 'project:project:read', context)).resolves.toBe(
        false,
      );
      await expect(service.canApiKey(mcpKey('inv'), 'project:project:read', context)).resolves.toBe(
        false,
      );
    });

    it('denies an unknown user, a missing userId and a project-bound key', async () => {
      const context = { scope: 'project' as const, projectId: 'kettu' };
      await expect(
        service.canApiKey(mcpKey('ghost'), 'project:project:read', context),
      ).resolves.toBe(false);
      await expect(service.canApiKey(mcpKey(null), 'project:project:read', context)).resolves.toBe(
        false,
      );
      await expect(
        service.canApiKey({ ...mcpKey(), projectId: 'kettu' }, 'project:project:read', context),
      ).resolves.toBe(false);
    });

    it('leaves personal api keys without permissions and project keys unchanged', async () => {
      userRepository.rows.set(
        'root',
        user({ id: 'root', role: role({ id: 'admin', slug: 'admin' }) }),
      );
      const context = { scope: 'project' as const, projectId: 'kettu' };
      await expect(
        service.canApiKey(
          { projectId: null, userId: 'root', role: null, audience: 'api' },
          'project:project:read',
          context,
        ),
      ).resolves.toBe(false);
      await expect(
        service.canApiKey(
          { projectId: null, userId: 'root', role: null },
          'project:project:read',
          context,
        ),
      ).resolves.toBe(false);

      const projectKey = {
        projectId: 'kettu',
        userId: null,
        audience: 'api' as const,
        role: role({
          id: 'r',
          slug: 'dev',
          scope: 'project',
          permissions: ['project:vault:secrets:read'],
        }),
      };
      await expect(
        service.canApiKey(projectKey, 'project:vault:secrets:read', context),
      ).resolves.toBe(true);
    });
  });

  describe('organization role authority cascades into its projects', () => {
    it('lets organization:projects:<action> satisfy the matching project:* check', async () => {
      userRepository.rows.set('jose', user({ id: 'jose', role: null }));
      projectLookup.organizationsByProjectId.set('kettu', 'gitops');
      userAccessRepository.rows.push(
        access({
          id: 'access-1',
          userId: 'jose',
          scope: 'organization',
          organizationId: 'gitops',
          role: role({
            id: 'org-developer',
            slug: 'org-developer',
            scope: 'organization',
            permissions: ['organization:projects:read', 'organization:projects:update'],
          }),
        }),
      );

      await expect(
        service.can('jose', 'project:project:read', { scope: 'project', projectId: 'kettu' }),
      ).resolves.toBe(true);
      await expect(
        service.can('jose', 'project:vault:secrets:read', { scope: 'project', projectId: 'kettu' }),
      ).resolves.toBe(true);
      await expect(
        service.can('jose', 'project:project:update', { scope: 'project', projectId: 'kettu' }),
      ).resolves.toBe(true);
      // org-developer has no organization:projects:delete grant, so nothing project-scoped
      // that maps to "delete" should be authorized either
      await expect(
        service.can('jose', 'project:project:delete', { scope: 'project', projectId: 'kettu' }),
      ).resolves.toBe(false);
    });

    it('organization:projects:all satisfies every action inside the org projects', async () => {
      userRepository.rows.set('jose', user({ id: 'jose', role: null }));
      projectLookup.organizationsByProjectId.set('kettu', 'gitops');
      userAccessRepository.rows.push(
        access({
          id: 'access-1',
          userId: 'jose',
          scope: 'organization',
          organizationId: 'gitops',
          role: role({
            id: 'custom-org-role',
            slug: 'custom-org-role',
            scope: 'organization',
            permissions: ['organization:projects:all'],
          }),
        }),
      );

      await expect(
        service.can('jose', 'project:roles:delete', { scope: 'project', projectId: 'kettu' }),
      ).resolves.toBe(true);
    });

    it('does not let unrelated organization permissions leak into project checks', async () => {
      userRepository.rows.set('jose', user({ id: 'jose', role: null }));
      projectLookup.organizationsByProjectId.set('kettu', 'gitops');
      userAccessRepository.rows.push(
        access({
          id: 'access-1',
          userId: 'jose',
          scope: 'organization',
          organizationId: 'gitops',
          role: role({
            id: 'org-users-manager',
            slug: 'org-users-manager',
            scope: 'organization',
            permissions: ['organization:users:all'],
          }),
        }),
      );

      await expect(
        service.can('jose', 'project:project:read', { scope: 'project', projectId: 'kettu' }),
      ).resolves.toBe(false);
    });

    it('a project-specific assignment wins over broader organization access (most-specific-wins)', async () => {
      userRepository.rows.set('jose', user({ id: 'jose', role: null }));
      userAccessRepository.rows.push(
        // full authority over the organization's projects...
        access({
          id: 'access-org',
          userId: 'jose',
          scope: 'organization',
          organizationId: 'gitops',
          role: role({
            id: 'org-full-access',
            slug: 'org-full-access',
            scope: 'organization',
            permissions: ['organization:projects:all'],
          }),
        }),
        // ...but explicitly only a viewer on this one project
        access({
          id: 'access-project',
          userId: 'jose',
          scope: 'project',
          projectId: 'kettu',
          project: { id: 'kettu', organizationId: 'gitops' },
          role: role({
            id: 'project-viewer',
            slug: 'project-viewer',
            scope: 'project',
            permissions: ['project:project:read'],
          }),
        }),
      );

      // the explicit project-viewer assignment is authoritative: read passes...
      await expect(
        service.can('jose', 'project:project:read', { scope: 'project', projectId: 'kettu' }),
      ).resolves.toBe(true);
      // ...but the organization's organization:projects:all must NOT leak through and grant
      // write access the project-level role doesn't have.
      await expect(
        service.can('jose', 'project:project:update', { scope: 'project', projectId: 'kettu' }),
      ).resolves.toBe(false);
      await expect(
        service.can('jose', 'project:project:delete', { scope: 'project', projectId: 'kettu' }),
      ).resolves.toBe(false);
    });
  });

  describe('canManageOrganization / canViewOrganization', () => {
    it('admits an organization-scope role, regardless of its permissions', async () => {
      const jose = user({ id: 'jose', role: null });
      userAccessRepository.rows.push(
        access({
          id: 'access-1',
          userId: 'jose',
          scope: 'organization',
          organizationId: 'gitops',
          role: role({ id: 'org-developer', slug: 'org-developer', scope: 'organization' }),
        }),
      );

      await expect(service.canManageOrganization(jose, 'gitops')).resolves.toBe(true);
      await expect(service.canViewOrganization(jose, 'gitops')).resolves.toBe(true);
    });

    it('does not let a project-only user manage the parent organization', async () => {
      const jose = user({ id: 'jose', role: null });
      userAccessRepository.rows.push(
        access({
          id: 'access-1',
          userId: 'jose',
          scope: 'project',
          projectId: 'kettu',
          project: { id: 'kettu', organizationId: 'gitops' },
          role: role({ id: 'project-viewer', slug: 'project-viewer', scope: 'project' }),
        }),
      );

      await expect(service.canManageOrganization(jose, 'gitops')).resolves.toBe(false);
    });

    it('lets a project-only user view (not manage) the parent organization', async () => {
      const jose = user({ id: 'jose', role: null });
      userAccessRepository.rows.push(
        access({
          id: 'access-1',
          userId: 'jose',
          scope: 'project',
          projectId: 'kettu',
          project: { id: 'kettu', organizationId: 'gitops' },
          role: role({ id: 'project-viewer', slug: 'project-viewer', scope: 'project' }),
        }),
      );

      await expect(service.canViewOrganization(jose, 'gitops')).resolves.toBe(true);
      await expect(service.canViewOrganization(jose, 'other-org')).resolves.toBe(false);
    });

    it('denies a user with no access rows at all', async () => {
      const jose = user({ id: 'jose', role: null });
      await expect(service.canManageOrganization(jose, 'gitops')).resolves.toBe(false);
      await expect(service.canViewOrganization(jose, 'gitops')).resolves.toBe(false);
    });
  });

  describe('organizationIdsForUser', () => {
    it('returns null for a cluster admin (no restriction)', async () => {
      const jose = user({ id: 'jose', role: role({ id: 'admin', slug: 'admin' }) });
      await expect(service.organizationIdsForUser(jose)).resolves.toBeNull();
    });

    it('returns an empty list for a user with no access rows', async () => {
      const jose = user({ id: 'jose', role: null });
      await expect(service.organizationIdsForUser(jose)).resolves.toEqual([]);
    });

    it('collects organizations from direct organization access', async () => {
      const jose = user({ id: 'jose', role: null });
      userAccessRepository.rows.push(
        access({
          id: 'access-1',
          userId: 'jose',
          scope: 'organization',
          organizationId: 'gitops',
          role: role({ id: 'org-developer', slug: 'org-developer', scope: 'organization' }),
        }),
      );

      await expect(service.organizationIdsForUser(jose)).resolves.toEqual(['gitops']);
    });

    it('collects the parent organization from project access, deduplicated', async () => {
      const jose = user({ id: 'jose', role: null });
      userAccessRepository.rows.push(
        access({
          id: 'access-1',
          userId: 'jose',
          scope: 'project',
          projectId: 'kettu',
          project: { id: 'kettu', organizationId: 'gitops' },
          role: role({ id: 'project-admin', slug: 'project-admin', scope: 'project' }),
        }),
        access({
          id: 'access-2',
          userId: 'jose',
          scope: 'organization',
          organizationId: 'gitops',
          role: role({ id: 'org-developer', slug: 'org-developer', scope: 'organization' }),
        }),
      );

      await expect(service.organizationIdsForUser(jose)).resolves.toEqual(['gitops']);
    });
  });
});
