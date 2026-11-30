import type { ChannelConnection } from '#lib/notifications/channel-connection';

type DeliveryAlert = {
  recipients: { userIds: readonly string[]; roleIds: readonly string[]; emails: readonly string[] };
  channelIds?: readonly string[];
};

type DeliveryChannel = { id: string; type: string; connection: ChannelConnection };

export type AlertDelivery = {
  /** At least one destination can deliver: email recipients, or a connected channel. */
  live: boolean;
  /** Types of the alert's channels that are disconnected, without repeats; `unknown` for one
   * that no longer exists, and also for an alert left with no destination at all. */
  disconnectedTypes: string[];
};

/**
 * Whether an alert still has somewhere to deliver. An alert whose only destinations are
 * disconnected channels is paused while it stays enabled, and can't be enabled until one of them
 * is connected again. Nothing is stored: it follows the channels, so it resumes on its own.
 */
export function alertDelivery(
  alert: DeliveryAlert,
  channels: readonly DeliveryChannel[],
): AlertDelivery {
  const byId = new Map(channels.map((channel) => [channel.id, channel]));
  const ids = alert.channelIds ?? [];
  const picked = ids.map((id) => byId.get(id));
  const disconnectedTypes = [
    ...new Set(
      ids.length === 0
        ? ['unknown']
        : picked
            .filter((channel) => !channel || channel.connection !== 'connected')
            .map((channel) => channel?.type ?? 'unknown'),
    ),
  ];
  const hasEmail =
    alert.recipients.userIds.length +
      alert.recipients.roleIds.length +
      alert.recipients.emails.length >
    0;
  // an alert left with no recipients and no channels (its only channel was deleted) sends nothing
  const live = hasEmail || picked.some((channel) => channel?.connection === 'connected');
  return { live, disconnectedTypes };
}
