import { Notification } from './notification';
import type { NotificationTransport } from './transport';
import { registerTransport } from './notify';
import type { WebhookUrlError } from '../http/webhook-request';

import { CHAT_CHANNEL_TYPES, type ChatChannelType } from './chat-types';

export {
  CHANNEL_LOCALES,
  CHAT_CHANNEL_TYPES,
  DEFAULT_CHANNEL_LOCALE,
  isChannelLocale,
  isChatChannelType,
  type ChannelLocale,
  type ChatChannelType,
} from './chat-types';

/**
 * Provider-neutral content of a channel message; each transport turns it into its own format
 * (Block Kit, Cards v2, signed JSON). Texts are already translated and plain: transports escape
 * them for their format.
 */
export type ChannelMessage = {
  title: string;
  summary: string;
  eventLabel: string;
  fields: Array<{ label: string; value: string }>;
  occurredAt?: string;
  location?: { label: string; name: string };
  organization?: { label: string; name: string };
  labels?: { date: string; changes: string; before: string; after: string; empty: string };
  changes?: Array<{ label: string; before: string | null; after: string | null }>;
  link: { url: string; label: string } | null;
  suppressed: number;
  note?: string;
  text: string;
  test: boolean;
  event?: {
    id: string;
    type: string;
    occurredAt: string;
    scope: Record<string, unknown>;
    /** Catalog field values by key, sensitive ones left out (no labels, no formatting). */
    fields?: Record<string, unknown>;
  };
  alert?: { id: string; name: string };
};

export type ChatNotificationInput = {
  channel: ChatChannelType;
  destination: string;
  message: ChannelMessage;
  deliveryId?: string;
  signingSecrets?: string[];
};

export class ChatNotification extends Notification {
  readonly channel: ChatChannelType;
  readonly destination: string;
  readonly message: ChannelMessage;
  readonly deliveryId: string;
  readonly signingSecrets: readonly string[];

  constructor(input: ChatNotificationInput) {
    super();
    this.channel = input.channel;
    this.destination = input.destination;
    this.message = input.message;
    this.deliveryId = input.deliveryId ?? crypto.randomUUID();
    this.signingSecrets = input.signingSecrets ?? [];
  }

  validate(): void {
    if (!this.destination) throw new Error('ChatNotification requires a destination');
    if (!this.message.title.trim()) throw new Error('ChatNotification requires a title');
  }
}

export type DestinationCheck =
  { ok: true; url: URL; destination?: string } | { ok: false; error: WebhookUrlError };

export interface ChatTransport extends NotificationTransport<ChatNotification> {
  validateDestination(raw: unknown): DestinationCheck | Promise<DestinationCheck>;
  readonly signed?: boolean;
}

/** No transport is registered for a channel type (recorded as the channel's `lastError`). */
export class ChatTransportUnavailableError extends Error {
  constructor(type: ChatChannelType) {
    super(`No transport registered for channel type ${type}`);
    this.name = 'TransportUnavailable';
  }
}

const CHAT_TRANSPORTS_KEY = Symbol.for('gitops.notifications.chat-transports');
type GlobalWithChatTransports = typeof globalThis & {
  [CHAT_TRANSPORTS_KEY]?: Map<ChatChannelType, ChatTransport>;
};

function registry(): Map<ChatChannelType, ChatTransport> {
  return ((globalThis as GlobalWithChatTransports)[CHAT_TRANSPORTS_KEY] ??= new Map());
}

export function registerChatTransport(type: ChatChannelType, transport: ChatTransport): void {
  registry().set(type, transport);
  registerTransport(type, transport as NotificationTransport<never>);
}

export function getChatTransport(type: ChatChannelType): ChatTransport | null {
  return registry().get(type) ?? null;
}

export function availableChatTypes(): ChatChannelType[] {
  return CHAT_CHANNEL_TYPES.filter((type) => registry().has(type));
}

export function resetChatTransports(): void {
  registry().clear();
}
