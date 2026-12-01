import { absoluteUrl } from '#lib/server/infra/notifications';
import {
  GOOGLE_CHAT_EVENTS_PATH,
  googleChatAppStatus,
  isGoogleChatEnabled,
} from '#modules/notifications';

// the admin area is guarded by hooks.server.ts (cluster admins only)
export function load({ url }) {
  const app = googleChatAppStatus();
  return {
    enabled: isGoogleChatEnabled(),
    app: app.configured
      ? { configured: true as const, projectNumber: app.projectNumber }
      : { configured: false as const, reason: app.reason },
    eventsUrl: absoluteUrl(GOOGLE_CHAT_EVENTS_PATH) ?? `${url.origin}${GOOGLE_CHAT_EVENTS_PATH}`,
  };
}
