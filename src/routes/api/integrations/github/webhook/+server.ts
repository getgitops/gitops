import {
  gitWebhookService,
  parseGithubEvent,
  processWebhookDeliveries,
  readGithubAppConfig,
  verifyGithubSignature,
} from '#modules/git-providers';
import { createLogger } from '#lib/server/logger';

const log = createLogger('git-webhook');

/** GitHub caps webhook payloads at 25 MB. */
const MAX_BODY_BYTES = 25 * 1024 * 1024;

const reply = (status: number, body?: Record<string, unknown>) =>
  body ? Response.json(body, { status }) : new Response(null, { status });

/**
 * GitHub App webhook (ADR 0007), public in `hooks.server.ts`. Order matters: size, then the
 * signature over the raw body, and only then JSON parsing and the delivery id. Whatever the event
 * needs is done after answering 202.
 */
export async function POST({ request }) {
  const config = readGithubAppConfig();
  if (!config.enabled) return reply(404);

  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return reply(413);
  const rawBody = new Uint8Array(await request.arrayBuffer());
  if (rawBody.byteLength > MAX_BODY_BYTES) return reply(413);

  if (
    !verifyGithubSignature(
      rawBody,
      request.headers.get('x-hub-signature-256'),
      config.webhookSecret,
    )
  ) {
    return reply(401);
  }

  const delivery = request.headers.get('x-github-delivery') ?? '';
  const eventName = request.headers.get('x-github-event') ?? '';
  if (delivery && !processWebhookDeliveries().markSeen(delivery)) {
    return reply(200, { duplicate: true });
  }
  if (eventName === 'ping') return reply(200);

  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(rawBody));
  } catch {
    return reply(400);
  }

  const event = parseGithubEvent(eventName, payload);
  const context = {
    event: eventName,
    action: (payload as { action?: unknown } | null)?.action,
    delivery,
    installationId: event?.installationExternalId,
  };
  if (!event) {
    log.debug(context, '[git-webhook] event ignored');
    return reply(202);
  }

  // not awaited: GitHub expects an answer within seconds
  void gitWebhookService.handle('github', event).catch((error) => {
    log.error(error, `[git-webhook] ${eventName} could not be processed`);
  });
  return reply(202);
}
