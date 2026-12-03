import crypto from 'crypto';
import { PasswordService } from './password.service';
import { SessionService } from './session.service';
import { UserRepository } from '../infrastructure/repositories/user.repository';
import { RoleRepository } from '../infrastructure/repositories/role.repository';
import {
  CLUSTER_ADMIN_PERMISSIONS,
  CLUSTER_USER_PERMISSIONS,
} from '../domain/role-permissions.data';

// same name and same set of permissions (order does not matter): nothing to write
function roleNeedsUpdate(
  role: { name: string; permissions: readonly string[] },
  name: string,
  permissions: readonly string[],
): boolean {
  if (role.name !== name) return true;
  const current = new Set(role.permissions);
  return (
    current.size !== new Set(permissions).size || permissions.some((item) => !current.has(item))
  );
}

export class AuthService {
  constructor(
    private readonly userRepository: UserRepository,
    private readonly roleRepository: RoleRepository,
    private readonly passwordService: PasswordService,
    private readonly sessionService: SessionService,
  ) {}

  async bootstrapDefaults(): Promise<void> {
    this.passwordService.ensureEncryptionKey();

    const clusterAdminRole = await this.ensureClusterAdminRole();
    await this.ensureClusterUserRole();

    const adminExists = await this.userRepository.findByUsername('admin');
    if (!adminExists) {
      // const roleAdmin = await this.roleRepository
      // console.error('No admin user found. Please create an admin user to access the system.');
      // await this.userRepository.createUser({
      //   id: crypto.randomUUID(),
      //   username: 'admin',
      //   email: null,
      //   passwordHash: this.passwordService.hashPassword('admin'),
      //   role: '00000000-0000-0000-0000-000000000001',
      // });
      // console.log('Default admin user created (admin:admin)');
      return;
    }

    if (adminExists.role?.id !== clusterAdminRole.id) {
      await this.userRepository.updateRoleId(adminExists.id, clusterAdminRole.id);
    }
  }

  private async ensureClusterAdminRole(): Promise<any> {
    const existing = await this.roleRepository.findBySlug('cluster-admin', 'cluster');

    if (existing) {
      // written at every start before: a write (and a commit) for a role that did not change
      if (roleNeedsUpdate(existing, 'GitOps Admin', CLUSTER_ADMIN_PERMISSIONS)) {
        await this.roleRepository.update(existing.id, {
          name: 'GitOps Admin',
          permissions: CLUSTER_ADMIN_PERMISSIONS,
        });
        const updated = await this.roleRepository.findById(existing.id);
        if (!updated) throw new Error('Failed to load cluster-admin role');
        return updated;
      }
      return existing;
    }

    await this.roleRepository.create({
      id: crypto.randomUUID(),
      slug: 'cluster-admin',
      name: 'GitOps Admin',
      scope: 'cluster',
      permissions: CLUSTER_ADMIN_PERMISSIONS,
    });

    const created = await this.roleRepository.findBySlug('cluster-admin', 'cluster');
    if (!created) throw new Error('Failed to create cluster-admin role');
    return created;
  }

  private async ensureClusterUserRole(): Promise<any> {
    const existing = await this.roleRepository.findBySlug('cluster-user', 'cluster');

    if (existing) {
      if (roleNeedsUpdate(existing, 'GitOps User', CLUSTER_USER_PERMISSIONS)) {
        await this.roleRepository.update(existing.id, {
          name: 'GitOps User',
          permissions: CLUSTER_USER_PERMISSIONS,
        });
        const updated = await this.roleRepository.findById(existing.id);
        if (!updated) throw new Error('Failed to load cluster-user role');
        return updated;
      }
      return existing;
    }

    await this.roleRepository.create({
      id: crypto.randomUUID(),
      slug: 'cluster-user',
      name: 'GitOps User',
      scope: 'cluster',
      permissions: CLUSTER_USER_PERMISSIONS,
    });

    const created = await this.roleRepository.findBySlug('cluster-user', 'cluster');
    if (!created) throw new Error('Failed to create cluster-user role');
    return created;
  }

  async authenticate(email: string, password: string): Promise<any> {
    const user = await this.userRepository.findByEmail(email.trim().toLowerCase());
    if (!user) {
      return null;
    }

    if (!this.passwordService.verifyPassword(password, user.password)) {
      return null;
    }

    return {
      id: user.id,
      username: user.username,
      email: user.email,
      role: user.role,
    };
  }

  createSessionToken(userId: string): string {
    return this.sessionService.createToken(userId);
  }

  // self-service signup: always creates a plain cluster-user, no organization membership yet
  async register(input: { username: string; email: string; password: string }): Promise<{
    id: string;
    username: string;
    email: string | null;
  }> {
    const username = input.username.trim();
    const email = input.email.trim().toLowerCase();
    const password = input.password;

    if (!username) throw new Error('Username is required');
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error('A valid email is required');
    }
    if (!password || password.length < 8) {
      throw new Error('Password must be at least 8 characters long');
    }

    if (await this.userRepository.findByUsername(username)) {
      throw new Error('Username is already taken');
    }
    if (await this.userRepository.findByEmail(email)) {
      throw new Error('Email is already registered');
    }

    const clusterUserRole = await this.ensureClusterUserRole();

    await this.userRepository.createUser({
      id: crypto.randomUUID(),
      username,
      email,
      passwordHash: this.passwordService.hashPassword(password),
      role: clusterUserRole.toJson(),
    });

    const user = await this.userRepository.findByUsername(username);
    if (!user) throw new Error('Failed to register user');

    return { id: user.id, username: user.username, email: user.email };
  }

  async resolveAuthenticatedUser(sessionToken: string | undefined): Promise<any> {
    const userId = this.sessionService.parseAndVerifyToken(sessionToken);
    if (!userId) {
      return null;
    }
    return this.sessionUserById(userId);
  }

  /**
   * The user linked to an external identity (`provider` + `providerId`, e.g. a Slack
   * `<team>:<user>`), or `null`. Callers acting for it must refuse a `disabled` user.
   */
  async findByExternalIdentity(
    provider: string,
    providerId: string,
  ): Promise<{ id: string; username: string; email: string | null; disabled: boolean } | null> {
    const user = await this.userRepository.findByAuthProvider(provider, providerId);
    if (!user) return null;
    return { id: user.id, username: user.username, email: user.email, disabled: user.disabled };
  }

  /** External identities linked to `userId` (Google sign-in, Slack, Google Chat…). */
  async externalIdentitiesOf(
    userId: string,
  ): Promise<Array<{ provider: string; providerId: string | null }>> {
    const user = await this.userRepository.findById(userId);
    if (!user || user.disabled) return [];
    return user.authProviders.map(({ provider, providerId }) => ({ provider, providerId }));
  }

  /**
   * Links an external identity to `userId`. `taken` when another user already has it: an identity
   * belongs to one GitOps user, and moving it must be an explicit unlink first.
   */
  async linkExternalIdentity(
    userId: string,
    provider: string,
    providerId: string,
  ): Promise<'linked' | 'taken' | 'not_found'> {
    const owner = await this.userRepository.findByAuthProvider(provider, providerId);
    if (owner && owner.id !== userId) return 'taken';
    if (owner) return 'linked';
    const user = await this.userRepository.findById(userId);
    if (!user) return 'not_found';
    await this.userRepository.updateAuthProviders(userId, [
      ...user.authProviders,
      { provider, providerId },
    ]);
    return 'linked';
  }

  /** The same shape as a session's `locals.user`, for requests that act as a user by other means. */
  async sessionUserById(userId: string): Promise<any> {
    const user = await this.userRepository.findById(userId);
    if (!user) {
      return null;
    }

    return {
      id: user.id,
      username: user.username,
      email: user.email,
      disabled: user.disabled,
      role: user.role
        ? {
            id: user.role.id,
            name: user.role.name,
            slug: user.role.slug,
            scope: user.role.scope,
            organizationId: user.role.organizationId,
            projectId: user.role.projectId,
            permissions: Array.isArray(user.role.permissions) ? user.role.permissions : [],
          }
        : null,
    };
  }
}
