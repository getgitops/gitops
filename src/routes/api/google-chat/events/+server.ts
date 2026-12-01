import { json } from '@sveltejs/kit';
import { absoluteUrl } from '#lib/server/infra/notifications';
import { connectGoogleChatSpaceAs } from '#lib/server/notifications/channels';
import {
  GOOGLE_CHAT_EVENTS_PATH,
  GoogleChatRequestError,
  googleChatAppService,
  googleChatRequestVerifier,
  readGoogleChatAppConfig,
  type GoogleChatEvent,
} from '#modules/notifications';

/**
 * Events of the GitOps Google Chat app (the HTTP endpoint URL of its configuration). No session
 * or API key: Google signs a bearer token for every request, checked against the project number
 * or this endpoint's URL. Without the app configured the endpoint does not exist.
 */
export async function POST({ request, url, locals }) {
  let projectNumber: string;
  try {
    const config = readGoogleChatAppConfig();
    if (!config) return json({ error: 'Not found' }, { status: 404 });
    projectNumber = config.projectNumber;
  } catch {
    return json({ error: 'Not found' }, { status: 404 });
  }
  const endpointUrl =
    absoluteUrl(GOOGLE_CHAT_EVENTS_PATH) ?? `${url.origin}${GOOGLE_CHAT_EVENTS_PATH}`;
  try {
    await googleChatRequestVerifier.verify(request.headers.get('authorization'), {
      projectNumber,
      endpointUrl,
    });
  } catch (error) {
    if (error instanceof GoogleChatRequestError) {
      // the token's issuer and audience say which setting differs (never the token itself)
      locals.logger.warn(
        { reason: error.message, ...error.details, expectedAudience: [projectNumber, endpointUrl] },
        '[google-chat] request refused',
      );
    } else {
      locals.logger.error(error, '[google-chat] verify');
    }
    return json({ error: 'Unauthorized' }, { status: 401 });
  }
  const event = (await request.json().catch(() => null)) as GoogleChatEvent | null;
  if (!event || typeof event !== 'object') return json({ error: 'Bad request' }, { status: 400 });
  locals.logger.info(
    {
      type: event.type ?? null,
      space: event.space?.name ?? null,
      spaceType: event.space?.spaceType ?? event.space?.type ?? null,
    },
    '[google-chat] event',
  );
  try {
    return json(
      await googleChatAppService.handleEvent(event, { connect: connectGoogleChatSpaceAs }),
    );
  } catch (error) {
    locals.logger.error(error, '[google-chat] event failed');
    return json({ text: 'GitOps: something went wrong.' });
  }
}
