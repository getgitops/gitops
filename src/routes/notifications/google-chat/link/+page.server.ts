import { fail, redirect } from '@sveltejs/kit';
import { googleChatAppService } from '#modules/notifications';
import { LINK_PAGE_HEADERS } from '#lib/server/notifications/links';

/**
 * Links the Google Chat user who wrote to the GitOps app to the GitOps account signed in. Needs a
 * session: `hooks.server.ts` sends signed-out browsers to the login and back here afterwards.
 */
export function load({ url, locals, setHeaders }) {
  setHeaders(LINK_PAGE_HEADERS);
  if (!locals.user) throw redirect(303, '/auth/login');
  const token = url.searchParams.get('token') ?? '';
  const request = googleChatAppService.readLinkRequest(token);
  if (!request) return { token, link: { state: 'invalid' as const } };
  return {
    token,
    link: {
      state: 'ready' as const,
      chatUserName: request.chatUserName,
      username: locals.user.username as string,
    },
  };
}

export const actions = {
  async default({ request, locals }) {
    if (!locals.user) throw redirect(303, '/auth/login');
    const form = await request.formData();
    const result = await googleChatAppService.confirmLink(
      String(form.get('token') ?? ''),
      locals.user.id,
    );
    if (result !== 'linked') return fail(400, { result });
    return { result };
  },
};
