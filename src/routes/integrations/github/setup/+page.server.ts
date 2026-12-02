import { error, redirect } from '@sveltejs/kit';
import { gitConnectionService, GitConnectionError } from '#modules/git-providers';
import { organizationService } from '#modules/organization';
import { canManageConnections } from '#lib/server/git-connections';

/**
 * Setup URL of the GitHub App: GitHub sends the user back here after installing it
 * (`installation_id`, `setup_action`, `code`, `state`). Needs a session. Neither `code` nor
 * `state` is ever logged.
 */
export async function load({ url, locals, setHeaders }) {
  // the query holds a one-time OAuth code and the signed state
  setHeaders({ 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
  if (!locals.user) throw error(401, 'Authentication required');

  const state = url.searchParams.get('state');
  const peeked = gitConnectionService.peekState(state, locals.user.id);
  // installed straight from github.com, or an expired / foreign state: nothing to link
  if (!peeked) return { noState: true as const };

  const organization = await organizationService
    .getOrganization(peeked.organizationId)
    .catch(() => null);
  if (!organization) return { noState: true as const };

  if (!(await canManageConnections(locals, organization.id, 'create'))) {
    throw error(403, 'Forbidden');
  }

  const settings = `/org/${organization.slug}/settings/integrations`;
  let connectionId: string;
  try {
    const { connection } = await gitConnectionService.completeConnect({
      provider: 'github',
      state,
      installationId: url.searchParams.get('installation_id'),
      code: url.searchParams.get('code'),
      setupAction: url.searchParams.get('setup_action'),
      userId: locals.user.id,
    });
    connectionId = connection.id;
  } catch (cause) {
    if (cause instanceof GitConnectionError) {
      throw redirect(303, `${settings}?error=${encodeURIComponent(cause.code)}`);
    }
    throw cause;
  }
  throw redirect(303, `${settings}?connected=${encodeURIComponent(connectionId)}`);
}
