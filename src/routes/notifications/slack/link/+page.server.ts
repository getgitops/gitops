import { fail, redirect } from '@sveltejs/kit';
import { cancanService } from '#modules/auth';
import { organizationService } from '#modules/organization';
import { slackAppService } from '#modules/notifications';
import { LINK_PAGE_HEADERS } from '#lib/server/notifications/links';

/**
 * Links the Slack user of `/gitops login` to the GitOps account signed in. Needs a session:
 * `hooks.server.ts` sends signed-out browsers to the login and back here afterwards.
 */
export async function load({ url, locals, setHeaders }) {
  setHeaders(LINK_PAGE_HEADERS);
  if (!locals.user) throw redirect(303, '/auth/login');
  const token = url.searchParams.get('token') ?? '';
  const request = await slackAppService.readLinkRequest(token);
  if (!request) return { token, link: { state: 'invalid' as const } };
  // only the organizations of the workspace this account can see: the page never names the rest
  const organizations = [];
  for (const organizationId of request.organizationIds) {
    if (!(await cancanService.canViewOrganization(locals.user, organizationId))) continue;
    const organization = await organizationService
      .getOrganization(organizationId)
      .catch(() => null);
    if (organization) organizations.push(organization.name);
  }
  if (!organizations.length) return { token, link: { state: 'forbidden' as const } };
  return {
    token,
    link: {
      state: 'ready' as const,
      teamName: request.teamName,
      slackUserName: request.slackUserName,
      organization: organizations.join(', '),
      username: locals.user.username as string,
    },
  };
}

export const actions = {
  async default({ request, locals }) {
    if (!locals.user) throw redirect(303, '/auth/login');
    const form = await request.formData();
    const result = await slackAppService.confirmLink(
      String(form.get('token') ?? ''),
      locals.user.id,
    );
    if (result !== 'linked') return fail(400, { result });
    return { result };
  },
};
