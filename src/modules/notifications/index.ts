import {
  ChatNotification,
  ChatTransportUnavailableError,
  DeliveryQueue,
  absoluteUrl,
  availableChatTypes,
  getChatTransport,
  notify,
  registerChatTransport,
} from '#lib/server/infra/notifications';
import { mailLocale, translator } from '#lib/server/infra/notifications/i18n';
import { createWebhookTransport } from '#lib/server/infra/notifications/webhook/webhook.transport';
import { createSlackTransport } from '#lib/server/infra/notifications/slack/slack.transport';
import { createGoogleChatTransport } from '#lib/server/infra/notifications/google-chat/google-chat.transport';
import { eventBus } from '#lib/server/events';
import { isRetryableWebhookError, webhookRetryAfter } from '#lib/server/infra/http/webhook-request';
import { RateLimiter } from '#lib/server/infra/rate-limit';
import { createLogger } from '#lib/server/logger';
import { authService, cancanService, passwordService } from '../auth';
import { organizationService } from '../organization';
import { ExternalRecipientService } from './application/external-recipient.service';
import { NotificationSettingsService } from './application/notification-settings.service';
import {
  NotificationChannelService,
  type ChannelDelivery,
} from './application/notification-channel.service';
import { createChannelCipher } from './infrastructure/crypto/channel-cipher';
import { readWebhookChannelConfig } from './infrastructure/config/webhook.config';
import { readSlackAppConfig } from './infrastructure/config/slack-app.config';
import { isGoogleChatEnabled } from './infrastructure/config/google-chat.config';
import {
  googleChatAppStatus,
  readGoogleChatAppConfig,
} from './infrastructure/config/google-chat-app.config';
import { GoogleChatApiClient } from './infrastructure/google-chat/google-chat-api.client';
import { GoogleChatRequestVerifier } from './infrastructure/google-chat/google-chat-request.verifier';
import { GoogleChatAppService } from './application/google-chat-app.service';
import { SlackOAuthClient } from './infrastructure/slack/slack-oauth.client';
import { SlackConnectService } from './application/slack-connect.service';
import { SlackAppService } from './application/slack-app.service';
import { SlackApiClient } from './infrastructure/slack/slack-api.client';
import { SlackWorkspaceRepository } from './infrastructure/repositories/slack-workspace.repository';
import { NotificationChannelRepository } from './infrastructure/repositories/notification-channel.repository';
import { ExternalRecipientMailNotifier } from './infrastructure/external-recipient-mail.notifier';
import { ExternalRecipientRepository } from './infrastructure/repositories/external-recipient.repository';
import { NotificationSettingsRepository } from './infrastructure/repositories/notification-settings.repository';

const log = createLogger('notifications');

const settingsRepository = new NotificationSettingsRepository();

const LIMITERS_KEY = Symbol.for('gitops.notifications.verification-limiters');
type Limiters = { perAddress: RateLimiter; perOrganization: RateLimiter };
type GlobalWithLimiters = typeof globalThis & { [LIMITERS_KEY]?: Limiters };

// only the rate limits live on `globalThis`, so they survive HMR. The service must not: kept
// across a module reload, its repositories would read a stale GitDB client and cache
const limiters = ((globalThis as GlobalWithLimiters)[LIMITERS_KEY] ??= {
  perAddress: new RateLimiter({ limit: 3, windowMs: 60 * 60 * 1000 }),
  perOrganization: new RateLimiter({ limit: 30, windowMs: 60 * 60 * 1000 }),
});

export const externalRecipientService = new ExternalRecipientService(
  new ExternalRecipientRepository(),
  settingsRepository,
  new ExternalRecipientMailNotifier({
    send: (notification) => notify(notification),
    organizationName: async (id) =>
      (await organizationService.getOrganization(id).catch(() => null))?.name ?? null,
  }),
  {
    secret: () => passwordService.ensureEncryptionKey(),
    absoluteUrl: (path) => absoluteUrl(path),
    perAddressLimiter: limiters.perAddress,
    perOrganizationLimiter: limiters.perOrganization,
    logger: log,
  },
);

export const notificationSettingsService = new NotificationSettingsService(
  settingsRepository,
  externalRecipientService,
);

registerChatTransport('webhook', createWebhookTransport(readWebhookChannelConfig()));
registerChatTransport('slack', createSlackTransport());
const googleChatApi = new GoogleChatApiClient(() => readGoogleChatAppConfig());
const googleChatAppConfigured = () => googleChatAppStatus().configured;
registerChatTransport(
  'google-chat',
  createGoogleChatTransport({
    app: {
      configured: googleChatAppConfigured,
      send: (space, payload, params) => googleChatApi.createMessage(space, payload, params),
    },
  }),
);

const CHANNEL_QUEUE_KEY = Symbol.for('gitops.notifications.channel-queue');
const CHANNEL_SHUTDOWN_KEY = Symbol.for('gitops.notifications.channel-shutdown');
type GlobalWithChannelQueue = typeof globalThis & {
  [CHANNEL_QUEUE_KEY]?: DeliveryQueue<ChannelDelivery>;
  [CHANNEL_SHUTDOWN_KEY]?: boolean;
};

export const channelQueue: DeliveryQueue<ChannelDelivery> = ((globalThis as GlobalWithChannelQueue)[
  CHANNEL_QUEUE_KEY
] ??= new DeliveryQueue<ChannelDelivery>({
  // the transport comes from the process-wide registry, not from `notify()`: in dev the server code
  // runs in more than one Vite module runner (and HMR reloads it), and each copy of `notify` has
  // its own transport map, where the chat transports may be missing
  send: async (delivery) => {
    const transport = getChatTransport(delivery.type);
    if (!transport) throw new ChatTransportUnavailableError(delivery.type);
    const notification = new ChatNotification({
      channel: delivery.type,
      destination: delivery.destination,
      message: delivery.message,
      deliveryId: delivery.deliveryId,
      signingSecrets: delivery.signingSecrets,
    });
    notification.validate();
    await transport.send(notification);
  },
  concurrency: 3,
  retry: { isRetryable: isRetryableWebhookError, retryAfterMs: webhookRetryAfter },
  logger: createLogger('channels'),
  label: { prefix: '[channels]', noun: 'message', plural: 'messages' },
  describe: (delivery) => ({ channelId: delivery.channelId, type: delivery.type }),
  onSettled: (delivery, outcome) => delivery.report(outcome),
}));

export const notificationChannelService = new NotificationChannelService(
  new NotificationChannelRepository(),
  createChannelCipher(() => passwordService.ensureEncryptionKey()),
  { get: (type) => getChatTransport(type), available: () => availableChatTypes() },
  channelQueue,
  {
    logger: log,
    events: eventBus,
    canCreateType: (type) => {
      if (type === 'slack') return slackConnectService.isConfigured();
      // like the integration card: Google Chat needs the GitOps app, not only the flag
      if (type === 'google-chat') return isGoogleChatEnabled() && googleChatAppConfigured();
      return true;
    },
  },
);

/** "Add to Slack" (#97): OAuth install that returns the webhook of the channel the user picks. */
export const slackConnectService = new SlackConnectService({
  readConfig: () => readSlackAppConfig(),
  client: new SlackOAuthClient(),
  secret: () => passwordService.ensureEncryptionKey(),
});

/**
 * The GitOps Slack app (`/gitops`): workspaces installed per organization, Slack users linked to
 * their GitOps accounts, and channels named in Slack and connected through Slack's channel picker.
 */
export const slackAppService = new SlackAppService({
  readConfig: () => readSlackAppConfig(),
  workspaces: new SlackWorkspaceRepository(),
  cipher: createChannelCipher(() => passwordService.ensureEncryptionKey()),
  api: new SlackApiClient(),
  identities: {
    find: (provider, providerId) => authService.findByExternalIdentity(provider, providerId),
    link: (userId, provider, providerId) =>
      authService.linkExternalIdentity(userId, provider, providerId),
  },
  access: {
    async canCreateChannels(userId, organizationId) {
      const user = await authService.sessionUserById(userId);
      return cancanService.canSessionUser(user, 'organization:notifications:create', {
        scope: 'organization',
        organizationId,
      });
    },
    async canViewOrganization(userId, organizationId) {
      const user = await authService.sessionUserById(userId);
      return cancanService.canViewOrganization(user, organizationId);
    },
    organizationName: async (id) =>
      (await organizationService.getOrganization(id).catch(() => null))?.name ?? null,
  },
  channels: {
    async listSlack(organizationId) {
      const channels = await notificationChannelService.list({ organizationId, projectId: null });
      return channels
        .filter((channel) => channel.type === 'slack')
        .map((channel) => ({ name: channel.name, enabled: channel.enabled }));
    },
  },
  secret: () => passwordService.ensureEncryptionKey(),
});

/** The GitOps Google Chat app: events, account links and the spaces a user may connect. */
export const googleChatAppService = new GoogleChatAppService({
  enabled: () => isGoogleChatEnabled(),
  configured: googleChatAppConfigured,
  api: googleChatApi,
  identities: {
    externalIds: (userId) => authService.externalIdentitiesOf(userId),
    find: (provider, providerId) => authService.findByExternalIdentity(provider, providerId),
    link: (userId, provider, providerId) =>
      authService.linkExternalIdentity(userId, provider, providerId),
  },
  access: {
    async organizationsFor(userId) {
      const user = await authService.sessionUserById(userId);
      if (!user || user.disabled) return [];
      const organizations = await organizationService.listOrganizations().catch(() => []);
      const allowed: Array<{ id: string; name: string }> = [];
      for (const organization of organizations) {
        if (
          await cancanService.canSessionUser(user, 'organization:notifications:create', {
            scope: 'organization',
            organizationId: organization.id,
          })
        ) {
          allowed.push({ id: organization.id, name: organization.name });
        }
      }
      return allowed;
    },
    async canViewOrganization(userId, organizationId) {
      const user = await authService.sessionUserById(userId);
      return !!user && cancanService.canViewOrganization(user, organizationId);
    },
    organizationName: async (id) =>
      (await organizationService.getOrganization(id).catch(() => null))?.name ?? null,
  },
  channels: {
    async organizationsWith(space) {
      const channels = await notificationChannelService.withDestination('google-chat', space);
      return channels.map((channel) => ({
        organizationId: channel.organizationId,
        enabled: channel.enabled,
      }));
    },
    async disableSpace(space) {
      const count = await notificationChannelService.disableDestination('google-chat', space);
      log.info({ space, count }, '[google-chat] app removed from space: channels disabled');
      return count;
    },
    async restoreSpace(space) {
      const count = await notificationChannelService.restoreDestination('google-chat', space);
      log.info({ space, count }, '[google-chat] app added to space: channels restored');
      return count;
    },
  },
  translate: (locale) => translator(mailLocale(locale?.slice(0, 2))),
  absoluteUrl: (path) => absoluteUrl(path),
  secret: () => passwordService.ensureEncryptionKey(),
});

/** Checks the bearer token of a request to the Chat app's events endpoint. */
export const googleChatRequestVerifier = new GoogleChatRequestVerifier();

export function registerChannelShutdown(): void {
  const scope = globalThis as GlobalWithChannelQueue;
  if (scope[CHANNEL_SHUTDOWN_KEY]) return;
  scope[CHANNEL_SHUTDOWN_KEY] = true;
  process.once('sveltekit:shutdown' as never, () => {
    void channelQueue.drain(10_000);
  });
}

export {
  ExternalRecipientService,
  MAX_EXTERNAL_EMAILS,
  UNSUBSCRIBE_PATH,
  VERIFY_PATH,
  type DeliverableRecipient,
  type ExternalEmailCheck,
} from './application/external-recipient.service';
export type { AllowedDomainsUpdate } from './application/notification-settings.service';
export {
  ExternalRecipientNotFoundError,
  ExternalRecipientStateError,
  InvalidNotificationLinkError,
  NotificationSettingsValidationError,
  VerificationRateLimitedError,
  type ExternalEmailError,
  type ExternalRecipientStatus,
  type ExternalRecipientView,
} from './domain/external-recipient.domain';
export type { NotificationSettings } from './domain/notification-settings.domain';
export {
  NotificationChannelNotFoundError,
  NotificationChannelValidationError,
  MAX_CONSECUTIVE_FAILURES,
  type ChannelConnection,
  type ChannelLocation,
  type NotificationChannelView,
} from './domain/notification-channel.domain';
export type {
  ChannelInput,
  ChannelMessageSource,
  IssuedChannel,
} from './application/notification-channel.service';
export {
  SLACK_CONNECT_PATH,
  SLACK_LINK_PATH,
  SLACK_LINK_TTL_MS,
  SlackAppService,
  escapeSlack,
  type SlackChannelRequest,
  type SlackLinkResult,
  type SlackReply,
} from './application/slack-app.service';
export { SLACK_IDENTITY_PROVIDER, type SlackWorkspaceView } from './domain/slack-workspace.domain';
export {
  SLACK_CALLBACK_PATH,
  SLACK_COMMANDS_PATH,
  SLACK_DONE_PATH,
  SLACK_INTERACTIONS_PATH,
  SLACK_FLOW_COOKIE,
  SLACK_FLOW_COOKIE_PATH,
  SLACK_FLOW_TTL_MS,
  SlackConnectError,
  SlackConnectService,
  type SlackConnectErrorCode,
  type SlackCommandConnection,
  type SlackConnectStatus,
  type SlackConnection,
  type SlackFlowResult,
  type SlackInstall,
} from './application/slack-connect.service';
export { isGoogleChatEnabled } from './infrastructure/config/google-chat.config';
export {
  googleChatAppStatus,
  readGoogleChatAppConfig,
  type GoogleChatAppStatus,
} from './infrastructure/config/google-chat-app.config';
export { GoogleChatRequestError } from './infrastructure/google-chat/google-chat-request.verifier';
export {
  GOOGLE_CHAT_EVENTS_PATH,
  GOOGLE_CHAT_IDENTITY_PROVIDER,
  GOOGLE_CHAT_LINK_PATH,
  GoogleChatAppService,
  type ConnectSpace,
  type GoogleChatEvent,
  type GoogleChatLinkResult,
  type GoogleChatSpacesView,
} from './application/google-chat-app.service';
export { buildChannelTestMessage } from './infrastructure/channel-test-message';
export { normalizeEmail } from './domain/email-address';
