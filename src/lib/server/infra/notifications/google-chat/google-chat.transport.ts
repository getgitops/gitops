import {
  postJson,
  validateWebhookUrl,
  type WebhookUrlError,
  type WebhookUrlRule,
} from '../../http/webhook-request';
import { createGuardedFetch, type FetchLike } from '../../http/guarded-fetch';
import type { ChatNotification, ChatTransport, DestinationCheck } from '../chat-notification';
import { buildGoogleChatPayload, type GoogleChatPayload } from './google-chat-cards';

export const GOOGLE_CHAT_WEBHOOK_RULE: WebhookUrlRule = {
  hosts: ['chat.googleapis.com'],
  pathPrefix: '/v1/spaces/',
};

export const GOOGLE_CHAT_API_ORIGIN = 'https://chat.googleapis.com';

const MESSAGES_PATH = /^\/v1\/spaces\/[A-Za-z0-9_-]+\/messages$/;
/** A space the GitOps Chat app posts to through the API (`spaces/AAQAGG1o3Rw`). */
const SPACE_NAME = /^spaces\/[A-Za-z0-9_-]{1,128}$/;
/** Set by GitOps on every send; anything else in the query is refused. */
const THREAD_PARAMS = ['threadKey', 'messageReplyOption'];
const ALLOWED_PARAMS = new Set(['key', 'token', ...THREAD_PARAMS]);

export function isGoogleChatSpaceName(value: unknown): value is string {
  return typeof value === 'string' && SPACE_NAME.test(value.trim());
}

/**
 * Anti-SSRF check of a Google Chat Incoming Webhook: the fixed-host rules plus the exact shape
 * Google hands out, `https://chat.googleapis.com/v1/spaces/{space}/messages?key=…&token=…`.
 */
export function validateGoogleChatWebhookUrl(
  raw: unknown,
): { ok: true; url: URL } | { ok: false; error: WebhookUrlError } {
  const checked = validateWebhookUrl(raw, GOOGLE_CHAT_WEBHOOK_RULE);
  if (!checked.ok) return checked;
  const { url } = checked;
  if (!MESSAGES_PATH.test(url.pathname)) return { ok: false, error: 'path_not_allowed' };
  if (!url.searchParams.get('key') || !url.searchParams.get('token')) {
    return { ok: false, error: 'path_not_allowed' };
  }
  for (const name of url.searchParams.keys()) {
    if (!ALLOWED_PARAMS.has(name)) return { ok: false, error: 'path_not_allowed' };
  }
  return checked;
}

/** Thread parameters of one send: the messages of an alert go to the same thread. */
function threadParams(alertId: string | undefined): Record<string, string> {
  return alertId
    ? {
        threadKey: `gitops-alert-${alertId}`,
        messageReplyOption: 'REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD',
      }
    : {};
}

/**
 * The webhook URL of one send: the messages of an alert go to the same thread (`threadKey` from
 * the alert id), falling back to a new thread when the space has no threads.
 */
export function googleChatSendUrl(destination: string, alertId: string | undefined): string {
  const url = new URL(destination);
  for (const name of THREAD_PARAMS) url.searchParams.delete(name);
  for (const [name, value] of Object.entries(threadParams(alertId))) {
    url.searchParams.set(name, value);
  }
  return url.toString();
}

/**
 * The GitOps Chat app: posts to a space it is a member of through the Chat API, with the
 * service account's token. `configured()` is read on every call, so the variables can change.
 */
export type GoogleChatAppSender = {
  configured(): boolean;
  send(space: string, payload: GoogleChatPayload, params: Record<string, string>): Promise<void>;
};

export type GoogleChatTransportOptions = { fetch?: FetchLike; app?: GoogleChatAppSender };

/**
 * Google Chat (#98): Cards v2 messages, unsigned. A channel's destination is either the Incoming
 * Webhook of a space (fixed host, checked against SSRF) or, with the GitOps Chat app configured,
 * a space name (`spaces/…`) the app posts to through the API.
 */
export function createGoogleChatTransport(options: GoogleChatTransportOptions = {}): ChatTransport {
  const fetch = options.fetch ?? createGuardedFetch();
  const app = options.app;
  return {
    validateDestination(raw): DestinationCheck {
      if (isGoogleChatSpaceName(raw)) {
        if (!app?.configured()) return { ok: false, error: 'app_not_configured' };
        const space = raw.trim();
        return {
          ok: true,
          url: new URL(`/v1/${space}/messages`, GOOGLE_CHAT_API_ORIGIN),
          destination: space,
        };
      }
      return validateGoogleChatWebhookUrl(raw);
    },
    async send(notification: ChatNotification) {
      const message = notification.message;
      const payload = buildGoogleChatPayload(message);
      if (isGoogleChatSpaceName(notification.destination)) {
        if (!app) throw new Error('Google Chat app is not configured');
        await app.send(notification.destination, payload, threadParams(message.alert?.id));
        return;
      }
      const url = googleChatSendUrl(notification.destination, message.alert?.id);
      await postJson(url, payload, { fetch });
    },
  };
}
