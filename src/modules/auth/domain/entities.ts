export type Role = 'admin' | 'developer';

export type AuthUser = {
  id: string;
  username: string;
  email: string | null;
  passwordHash: string;
  role: Role;
  createdAt: string;
};

export type UserView = {
  id: string;
  username: string;
  email: string | null;
  role: RoleView;
  createdAt: string;
};

export type RoleView = {
  id: string;
  name: string;
  slug: string;
  scope: 'cluster' | 'organization' | 'project';
  organizationId: string | null;
  projectId: string | null;
  description?: string;
  permissions: string[];
  createdAt: string;
  updatedAt: string;
};

export type SessionRole = {
  id: string;
  name: string;
  slug: string;
  scope: 'cluster' | 'organization' | 'project';
  organizationId: string | null;
  projectId: string | null;
  permissions: string[];
};

export type AuthenticatedUser = {
  id: string;
  username: string;
  email: string | null;
  role: SessionRole | null;
};

export type CreateUserInput = {
  id: string;
  username: string;
  email: string | null;
  passwordHash: string;
  role: RoleView;
  status?: 'active' | 'invited';
};

export type UpdateUserInput = {
  actorUserId: string;
  targetUserId: string;
  password?: string;
  role?: RoleView;
};

export type ApiKeyView = {
  id: string;
  name: string;
  keyPrefix: string;
  userId: string | null;
  projectId: string | null;
  roleId: string | null;
  createdByUserId: string | null;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  /** Última rotación del secreto (regenerar); null si nunca se ha rotado. */
  rotatedAt?: string | null;
  /** 'mcp' keys are personal, act with their user's permissions and never reach the vault. */
  audience: 'api' | 'mcp';
  /** Client that obtained this key through OAuth (ADR 0006); null for manual keys. */
  oauthClientId?: string | null;
  /** When the refresh token of an OAuth key stops being valid (sliding window). */
  refreshExpiresAt?: string | null;
  createdAt: string;
};

/** Identity resolved from an `Authorization: Bearer` API key, the machine-to-machine counterpart of `AuthenticatedUser`. */
export type AuthenticatedApiKey = {
  id: string;
  name: string;
  keyPrefix: string;
  projectId: string | null;
  organizationId: string | null;
  userId: string | null;
  role: SessionRole | null;
  /** Absent means 'api'. */
  audience?: 'api' | 'mcp';
  /** True when the key was issued through OAuth (ADR 0006). */
  oauth?: boolean;
};
