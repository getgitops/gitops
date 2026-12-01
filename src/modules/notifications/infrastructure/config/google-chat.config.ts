import * as env from '$app/env/private';

/**
 * `GOOGLE_CHAT_ENABLED` switches Google Chat channels on for the whole installation (off by
 * default). While it is off no Google Chat channel can be created, the existing ones count as
 * disconnected (`integration_disabled`: they deliver nothing) and alerts can't pick them; alerts
 * whose only destination is a Google Chat channel are paused until it is switched on again.
 * Read on every call so config reloads and tests see fresh values.
 */
export function isGoogleChatEnabled(): boolean {
  const raw = env.GOOGLE_CHAT_ENABLED?.trim()
    .replace(/^["']|["']$/g, '')
    .toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'yes';
}
