import { GitConnectionError } from '#modules/git-providers';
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
