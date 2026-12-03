import type { GitProviderId } from './git-provider';

/**
 * A connection is one provider installation (a GitHub App installation today) that an
 * organization has linked. An organization can have any number of them, of any provider
 * (docs/adr/0007-repo-discovery.md). No secret is ever part of it.
 */

export const GIT_CONNECTION_PROVIDERS = ['github'] as const satisfies readonly GitProviderId[];
export const GIT_ACCOUNT_TYPES = ['organization', 'user'] as const;
export type GitAccountType = (typeof GIT_ACCOUNT_TYPES)[number];
export const GIT_REPOSITORY_SELECTIONS = ['all', 'selected'] as const;
export type GitRepositorySelection = (typeof GIT_REPOSITORY_SELECTIONS)[number];
export const GIT_CONNECTION_STATUSES = ['active', 'suspended', 'removed'] as const;
export type GitConnectionStatus = (typeof GIT_CONNECTION_STATUSES)[number];

export const MAX_CONNECTION_NAME_LENGTH = 80;

export type GitConnectionRow = {
  id: string;
  organizationId: string;
  provider: GitProviderId;
  name: string;
  /** The provider's stable installation id. */
  externalId: string;
  accountLogin: string;
  accountType: GitAccountType;
  repositorySelection: GitRepositorySelection;
  status: GitConnectionStatus;
  createdBy: string;
  lastSyncedAt: string | null;
  /** Short code of the last failure (`installation_not_found`…), never the provider's message. */
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
};

/** Short codes: the UI shows `integrations.errors.<code>`. */
export type GitConnectionErrorCode =
  | 'invalid_state'
  | 'state_used'
  | 'user_mismatch'
  | 'missing_code'
  | 'not_owner'
  | 'installation_taken'
  | 'not_configured'
  | 'provider_error'
  | 'invalid_name'
  | 'not_found';

export class GitConnectionError extends Error {
  constructor(
    readonly code: GitConnectionErrorCode,
    options?: { cause?: unknown },
  ) {
    super(code, options);
    this.name = 'GitConnectionError';
  }
}

function toIso(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  return typeof value === 'string' && value ? value : null;
}

const pick = <T extends string>(values: readonly T[], value: unknown, fallback: T): T =>
  values.includes(value as T) ? (value as T) : fallback;

/**
 * The name of a connection: trimmed, 1 to 80 characters. A blank `raw` takes `fallback` (the
 * account login when connecting); without one it is `invalid_name`.
 */
export function normalizeConnectionName(raw: unknown, fallback?: string): string {
  const value = typeof raw === 'string' ? raw.trim() : '';
  const name = value || (fallback ?? '').trim();
  if (!name || name.length > MAX_CONNECTION_NAME_LENGTH) {
    throw new GitConnectionError('invalid_name');
  }
  return name;
}

export class GitConnectionDomain implements GitConnectionRow {
  id: string;
  organizationId: string;
  provider: GitProviderId;
  name: string;
  externalId: string;
  accountLogin: string;
  accountType: GitAccountType;
  repositorySelection: GitRepositorySelection;
  status: GitConnectionStatus;
  createdBy: string;
  lastSyncedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;

  constructor(row: Record<string, any>) {
    this.id = row.id;
    this.organizationId = row.organizationId;
    this.provider = pick(GIT_CONNECTION_PROVIDERS, row.provider, 'github');
    this.name = row.name ?? '';
    this.externalId = String(row.externalId ?? '');
    this.accountLogin = row.accountLogin ?? '';
    this.accountType = pick(GIT_ACCOUNT_TYPES, row.accountType, 'organization');
    this.repositorySelection = pick(GIT_REPOSITORY_SELECTIONS, row.repositorySelection, 'selected');
    this.status = pick(GIT_CONNECTION_STATUSES, row.status, 'active');
    this.createdBy = row.createdBy ?? '';
    this.lastSyncedAt = toIso(row.lastSyncedAt);
    this.lastError = row.lastError ?? null;
    this.createdAt = toIso(row.createdAt) ?? new Date(0).toISOString();
    this.updatedAt = toIso(row.updatedAt) ?? this.createdAt;
  }

  toJson(): GitConnectionRow {
    return {
      id: this.id,
      organizationId: this.organizationId,
      provider: this.provider,
      name: this.name,
      externalId: this.externalId,
      accountLogin: this.accountLogin,
      accountType: this.accountType,
      repositorySelection: this.repositorySelection,
      status: this.status,
      createdBy: this.createdBy,
      lastSyncedAt: this.lastSyncedAt,
      lastError: this.lastError,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
    };
  }
}

/** Where the installation is managed on the provider (to uninstall or change repositories). */
export function installationManageUrl(
  webUrl: string,
  connection: Pick<GitConnectionRow, 'accountType' | 'accountLogin' | 'externalId'>,
): string {
  const base = webUrl.replace(/\/+$/, '');
  const id = encodeURIComponent(connection.externalId);
  return connection.accountType === 'organization'
    ? `${base}/organizations/${encodeURIComponent(connection.accountLogin)}/settings/installations/${id}`
    : `${base}/settings/installations/${id}`;
}
