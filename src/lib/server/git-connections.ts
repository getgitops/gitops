import { GitConnectionError, GitProviderError, GitRepositoryError } from '#modules/git-providers';
import { callerCan, type AlertLocals } from '#lib/server/alerts/access';

/** Git connections of an organization: `organization:integrations:<action>` (ADR 0007). */
export type ConnectionAction = 'read' | 'create' | 'update' | 'delete';

export function canManageConnections(
  locals: AlertLocals,
  organizationId: string,
  action: ConnectionAction,
): Promise<boolean> {
  return callerCan(locals, `organization:integrations:${action}`, {
    scope: 'organization',
    organizationId,
  });
}

/** The short code of a connection failure; anything else is a bug and is rethrown. */
export function connectionErrorCode(error: unknown): string {
  if (error instanceof GitConnectionError) return error.code;
  throw error;
}

export function connectionErrorStatus(code: string): number {
  return code === 'not_found' ? 404 : 400;
}

/** Repositories assigned to a project: `project:codereport:repositories:<action>` (ADR 0007). */
export function canManageProjectRepositories(
  locals: AlertLocals,
  project: { id: string; organization?: { id?: string | null } | null },
  action: 'read' | 'create' | 'delete',
): Promise<boolean> {
  return callerCan(locals, `project:codereport:repositories:${action}`, {
    scope: 'project',
    projectId: project.id,
    organizationId: project.organization?.id ?? undefined,
  });
}

/** The short code of a catalog failure (sync or assignment); anything else is a bug and is rethrown. */
export function repositoryErrorCode(error: unknown): string {
  if (error instanceof GitRepositoryError || error instanceof GitProviderError) return error.code;
  throw error;
}
