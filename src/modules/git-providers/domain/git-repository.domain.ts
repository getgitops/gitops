import type { GitProviderId } from './git-provider';

/**
 * A repository of the organization's catalog: what one of its connections can access
 * (docs/adr/0007-repo-discovery.md). A repository belongs to at most one project (v1).
 */

export const GIT_REPOSITORY_STATUSES = ['available', 'assigned', 'disconnected'] as const;
export type GitRepositoryStatus = (typeof GIT_REPOSITORY_STATUSES)[number];

export type GitRepositoryRow = {
  id: string;
  organizationId: string;
  connectionId: string;
  provider: GitProviderId;
  /** the provider's stable id, never the name */
  externalId: string;
  fullName: string;
  name: string;
  owner: string;
  defaultBranch: string;
  private: boolean;
  archived: boolean;
  htmlUrl: string;
  status: GitRepositoryStatus;
  projectId: string | null;
  serviceId: string | null;
  lastSyncedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

/** What a sync reports back, per connection. */
export type SyncSummary = { added: number; updated: number; disconnected: number; total: number };

export type OrganizationSyncResult = {
  connectionId: string;
  /** short code when the sync of that connection failed */
  error: string | null;
  summary: SyncSummary | null;
};

export type CatalogFilter = {
  status?: GitRepositoryStatus;
  connectionId?: string;
  search?: string;
};

/** A catalog row as the UI needs it: connection name and, once assigned, the project. */
export type CatalogEntry = GitRepositoryRow & {
  connectionName: string;
  project: { id: string; name: string; slug: string } | null;
};

/** Short codes: the UI shows `integrations.errors.<code>` or `codeReport.repositories.errors.<code>`. */
export type GitRepositoryErrorCode =
  | 'not_found'
  | 'not_available'
  | 'project_not_found'
  | 'service_not_found'
  | 'service_linked'
  | 'service_has_source'
  | 'repository_unavailable'
  | 'connection_suspended'
  | 'connection_removed'
  | 'not_configured'
  | 'service_failed'
  | 'invalid_request';

export class GitRepositoryError extends Error {
  constructor(
    readonly code: GitRepositoryErrorCode,
    options?: { cause?: unknown },
  ) {
    super(code, options);
    this.name = 'GitRepositoryError';
  }
}

const toIso = (value: unknown): string | null => {
  if (value instanceof Date) return value.toISOString();
  return typeof value === 'string' && value ? value : null;
};

/** Normalizes a stored row (dates, missing booleans) into a `GitRepositoryRow`. */
export function toGitRepositoryRow(row: Record<string, any>): GitRepositoryRow {
  const status = GIT_REPOSITORY_STATUSES.includes(row.status) ? row.status : 'available';
  const createdAt = toIso(row.createdAt) ?? new Date(0).toISOString();
  return {
    id: row.id,
    organizationId: row.organizationId,
    connectionId: row.connectionId,
    provider: row.provider ?? 'github',
    externalId: String(row.externalId ?? ''),
    fullName: row.fullName ?? '',
    name: row.name ?? '',
    owner: row.owner ?? '',
    defaultBranch: row.defaultBranch ?? '',
    private: Boolean(row.private),
    archived: Boolean(row.archived),
    htmlUrl: row.htmlUrl ?? '',
    status,
    projectId: row.projectId ?? null,
    serviceId: row.serviceId ?? null,
    lastSyncedAt: toIso(row.lastSyncedAt),
    createdAt,
    updatedAt: toIso(row.updatedAt) ?? createdAt,
  };
}
