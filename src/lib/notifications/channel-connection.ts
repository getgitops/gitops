/**
 * Whether a notification channel can deliver now, and why not: disabled by a person, by the
 * platform after repeated failures, its integration switched off in the environment (Slack without
 * `SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET`), or a type without transport. Shared by the
 * notifications module, the alerts module and the client.
 */
export const CHANNEL_CONNECTIONS = [
  'connected',
  'disabled',
  'failures',
  'integration_disabled',
  'unavailable',
] as const;
export type ChannelConnection = (typeof CHANNEL_CONNECTIONS)[number];
