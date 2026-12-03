import { fail, redirect, type Cookies } from '@sveltejs/kit';
import { cancanService } from '#modules/auth';
import {
  SLACK_FLOW_COOKIE,
  SLACK_FLOW_COOKIE_PATH,
  SLACK_FLOW_TTL_MS,
  googleChatAppService,
  notificationChannelService,
  slackAppService,
  slackConnectService,
  type ChannelLocation,
} from '#modules/notifications';
import type { AlertLocals } from '#lib/server/alerts/access';
import { CHAT_CHANNEL_TYPES } from '#lib/server/infra/notifications/chat-types';
import { isGoogleChatSpaceName } from '#lib/server/infra/notifications/google-chat/google-chat.transport';
import type {
  AppCardData,
  ChannelView,
  ChannelTypeOption,
  ChannelsSectionData,
  GoogleChatSpacesData,
} from '#lib/notifications/types';
import {
  canManageChannels,
  createChannel,
  deleteChannel,
  listChannels,
  removeSlackWorkspace,
  rotateChannelSecret,
  startSlackConnection,
  startSlackInstall,
  testChannel,
  updateChannel,
} from './channels';

const SLACK_SETUP_PATH = '/gitops-settings/slack';
const GOOGLE_CHAT_SETUP_PATH = '/gitops-settings/google-chat';

/**
 * The integrations and channels of an organization's notification settings; `null` without
 * `organization:notifications:read`, and for projects: channels belong to organizations (#119).
 */
export async function loadChannelsSection(
  locals: AlertLocals,
  location: ChannelLocation,
): Promise<ChannelsSectionData | null> {
  if (location.scope !== 'organization') return null;
  const listed = await listChannels(locals, location);
  if (!listed.ok) return null;
  const [canCreate, canUpdate, canDelete] = await Promise.all([
    canManageChannels(locals, location, 'create'),
    canManageChannels(locals, location, 'update'),
    canManageChannels(locals, location, 'delete'),
  ]);
  const { availableTypes } = listed.data;
  const isAdmin =
    !locals.apiKey &&
    cancanService.canAccessAdminArea(
      locals.user as Parameters<typeof cancanService.canAccessAdminArea>[0],
    );
  return {
    channels: listed.data.channels,
    availableTypes,
    channelTypes: channelTypeOptions(availableTypes),
    apps: [
      await slackAppCard(locals, location.organizationId, { canCreate, canDelete, isAdmin }),
      googleChatAppCard(listed.data.channels, isAdmin),
    ],
    canCreate,
    canUpdate,
    canDelete,
    slackConnect: canCreate && availableTypes.includes('slack'),
    googleChatSpaces:
      canCreate && availableTypes.includes('google-chat')
        ? await googleChatSpaces(locals, location)
        : null,
  };
}

/**
 * The GitOps Google Chat app's spaces for the caller (a person, not an API key): the ones the
 * app and the caller are both in, marked when the organization already has a channel for them.
 */
async function googleChatSpaces(
  locals: AlertLocals,
  location: ChannelLocation,
): Promise<GoogleChatSpacesData | null> {
  if (locals.apiKey || !locals.user?.id || !googleChatAppService.active()) return null;
  const view = await googleChatAppService.spacesFor(locals.user.id);
  if (!view.linked) return { state: 'unlinked' };
  if ('error' in view) return { state: 'error' };
  const connected = new Set(
    await notificationChannelService.destinationsOf(location, 'google-chat').catch(() => []),
  );
  return {
    state: 'ready',
    spaces: view.spaces.map((space) => ({
      name: space.name,
      displayName: space.displayName,
      connected: connected.has(space.name),
    })),
  };
}

/**
 * The "new channel" picker: what can be created, what is built but switched off in this
 * installation (shown disabled, like its integration card), and what is not built yet.
 */
function channelTypeOptions(availableTypes: readonly string[]): ChannelTypeOption[] {
  const registered = notificationChannelService.registeredTypes() as readonly string[];
  return CHAT_CHANNEL_TYPES.flatMap((type): ChannelTypeOption[] =>
    availableTypes.includes(type)
      ? [{ type, status: 'available' }]
      : [{ type, status: registered.includes(type) ? 'disabled' : 'coming_soon' }],
  );
}

/**
 * The GitOps Slack app (`/gitops`): disabled until `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET` and
 * `SLACK_SIGNING_SECRET` are set. Workspaces already connected stay listed and can be removed.
 */
async function slackAppCard(
  locals: AlertLocals,
  organizationId: string,
  input: { canCreate: boolean; canDelete: boolean; isAdmin: boolean },
): Promise<AppCardData> {
  const enabled =
    notificationChannelService.registeredTypes().includes('slack') &&
    slackConnectService.commandsEnabled();
  const installations = (await slackAppService.workspacesOf(organizationId)).map((workspace) => ({
    id: workspace.id,
    name: workspace.teamName,
  }));
  return {
    provider: 'slack',
    status: !enabled ? 'disabled' : installations.length > 0 ? 'installed' : 'available',
    canInstall: enabled && input.canCreate && !locals.apiKey && installations.length === 0,
    canRemove: input.canDelete,
    installations,
    setupPath: !enabled && input.isAdmin ? SLACK_SETUP_PATH : null,
  };
}

/**
 * The GitOps Google Chat app, like the Slack app: `disabled` until Google Chat is on
 * (`GOOGLE_CHAT_ENABLED`) and the app is configured (`GOOGLE_CHAT_APP_*`), `installed` once the
 * organization has a space connected through it, `available` otherwise. Webhook channels don't
 * count: they work without the app.
 */
function googleChatAppCard(channels: ChannelView[], isAdmin: boolean): AppCardData {
  const registered = notificationChannelService.registeredTypes().includes('google-chat');
  const active = registered && googleChatAppService.active();
  const installations = channels
    .filter(
      (channel) =>
        channel.type === 'google-chat' &&
        isGoogleChatSpaceName(channel.destinationMasked) &&
        channel.disabledReason !== 'integration',
    )
    .map((channel) => ({ id: channel.id, name: channel.name }));
  return {
    provider: 'google-chat',
    status: !registered
      ? 'coming_soon'
      : !active
        ? 'disabled'
        : installations.length > 0
          ? 'installed'
          : 'available',
    canInstall: false,
    canRemove: false,
    installations,
    setupPath: registered && !active && isAdmin ? GOOGLE_CHAT_SETUP_PATH : null,
  };
}

type ActionEvent = {
  request: Request;
  params: Record<string, string>;
  locals: AlertLocals;
  url: URL;
  cookies: Cookies;
};

const SLACK_AUTHORIZATION_ORIGIN = 'https://slack.com';

/** Form actions of an organization's integrations and channels. */
export function channelActions(resolve: (event: ActionEvent) => Promise<ChannelLocation>) {
  return {
    async createChannel(event: ActionEvent) {
      const location = await resolve(event);
      const form = await event.request.formData();
      const input = {
        type: String(form.get('type') ?? ''),
        name: String(form.get('name') ?? ''),
        destination: String(form.get('destination') ?? ''),
        locale: String(form.get('locale') ?? ''),
        enabled: true,
      };
      const result = await createChannel(event.locals, location, input);
      if (!result.ok) {
        // the destination is never echoed back: it has to be typed again
        return fail(result.status, {
          channelForm: 'create',
          channelDraft: { type: input.type, name: input.name, locale: input.locale },
          channelError: result.error,
          channelErrors: result.errors ?? {},
        });
      }
      // the signing secret is shown this once: the page renders it from the action result
      return {
        channelSaved: result.data.id,
        ...(result.data.signingSecret
          ? { channelSecret: { channelId: result.data.id, secret: result.data.signingSecret } }
          : {}),
      };
    },

    /**
     * Connects Google Chat spaces picked in the app's space picker: one channel per space, named
     * after it. Spaces the organization already has are skipped; each one is checked again.
     */
    async connectGoogleChatSpaces(event: ActionEvent) {
      const location = await resolve(event);
      const form = await event.request.formData();
      const locale = String(form.get('locale') ?? '');
      const picked = [...new Set(form.getAll('space').map(String))];
      const userId = event.locals.user?.id;
      if (!userId || event.locals.apiKey || location.scope !== 'organization') {
        return fail(403, { channelForm: 'google-chat', channelError: 'Forbidden' });
      }
      if (picked.length === 0) {
        return fail(400, {
          channelForm: 'google-chat',
          channelError: 'Invalid channel',
          channelErrors: { space: 'required' },
        });
      }
      const view = await googleChatAppService.spacesFor(userId);
      const names = new Map(
        view.linked && 'spaces' in view
          ? view.spaces.map((space) => [space.name, space.displayName])
          : [],
      );
      const existing = new Set(
        await notificationChannelService.destinationsOf(location, 'google-chat').catch(() => []),
      );
      let connected = 0;
      for (const space of picked) {
        if (existing.has(space)) continue;
        const name = (names.get(space) ?? space).slice(0, 80);
        const result = await createChannel(event.locals, location, {
          type: 'google-chat',
          name,
          destination: space,
          locale,
          enabled: true,
        });
        if (!result.ok) {
          return fail(result.status, {
            channelForm: 'google-chat',
            channelError: result.error,
            channelErrors: result.errors ?? {},
            googleChatConnected: connected,
          });
        }
        connected += 1;
      }
      return { googleChatConnected: connected };
    },

    /**
     * "Add to Slack": a plain (non-enhanced) form posts here and the browser follows the redirect
     * to Slack; the channel is created by `/notifications/slack/callback`.
     */
    async connectSlack(event: ActionEvent) {
      const location = await resolve(event);
      const form = await event.request.formData();
      const result = await startSlackConnection(event.locals, location, {
        locale: String(form.get('locale') ?? ''),
        returnTo: String(form.get('returnTo') ?? ''),
        origin: event.url.origin,
      });
      if (!result.ok) {
        return fail(result.status, { channelForm: 'slack', channelError: result.error });
      }
      // sameSite lax: Slack's redirect back is a top-level GET navigation, so the cookie travels
      event.cookies.set(SLACK_FLOW_COOKIE, result.data.flowCookie, {
        path: SLACK_FLOW_COOKIE_PATH,
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: SLACK_FLOW_TTL_MS / 1000,
      });
      throw redirect(303, result.data.authorizationUrl, {
        external: [SLACK_AUTHORIZATION_ORIGIN],
      });
    },

    /** Installs the GitOps Slack app for the organization (`/gitops`): off to Slack. */
    async installSlack(event: ActionEvent) {
      const location = await resolve(event);
      const form = await event.request.formData();
      const result = await startSlackInstall(event.locals, location.organizationId, {
        locale: String(form.get('locale') ?? ''),
        returnTo: String(form.get('returnTo') ?? ''),
        origin: event.url.origin,
      });
      if (location.scope !== 'organization' || !result.ok) {
        return fail(result.ok ? 400 : result.status, {
          channelForm: 'slack-app',
          channelError: result.ok ? 'Forbidden' : result.error,
        });
      }
      event.cookies.set(SLACK_FLOW_COOKIE, result.data.flowCookie, {
        path: SLACK_FLOW_COOKIE_PATH,
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: SLACK_FLOW_TTL_MS / 1000,
      });
      throw redirect(303, result.data.authorizationUrl, {
        external: [SLACK_AUTHORIZATION_ORIGIN],
      });
    },

    async removeSlackWorkspace(event: ActionEvent) {
      const location = await resolve(event);
      const form = await event.request.formData();
      const workspaceId = String(form.get('workspaceId') ?? '');
      const result = await removeSlackWorkspace(event.locals, location.organizationId, workspaceId);
      if (location.scope !== 'organization' || !result.ok) {
        return fail(result.ok ? 400 : result.status, {
          channelForm: 'slack-app',
          channelError: result.ok ? 'Forbidden' : result.error,
        });
      }
      return { slackWorkspaceRemoved: workspaceId };
    },

    async rotateChannelSecret(event: ActionEvent) {
      await resolve(event);
      const form = await event.request.formData();
      const channelId = String(form.get('channelId') ?? '');
      const result = await rotateChannelSecret(event.locals, channelId);
      if (!result.ok || !result.data.signingSecret) {
        return fail(result.ok ? 400 : result.status, {
          channelForm: channelId,
          channelError: result.ok ? 'not_signed' : result.error,
        });
      }
      return {
        channelSaved: channelId,
        channelSecret: { channelId, secret: result.data.signingSecret, rotated: true },
      };
    },

    async updateChannel(event: ActionEvent) {
      await resolve(event);
      const form = await event.request.formData();
      const channelId = String(form.get('channelId') ?? '');
      const result = await updateChannel(event.locals, channelId, {
        name: String(form.get('name') ?? ''),
        destination: String(form.get('destination') ?? ''),
        locale: String(form.get('locale') ?? ''),
      });
      if (!result.ok) {
        return fail(result.status, {
          channelForm: channelId,
          channelError: result.error,
          channelErrors: result.errors ?? {},
        });
      }
      return { channelSaved: channelId };
    },

    async toggleChannel(event: ActionEvent) {
      await resolve(event);
      const form = await event.request.formData();
      const channelId = String(form.get('channelId') ?? '');
      const result = await updateChannel(event.locals, channelId, {
        enabled: form.get('enabled') === 'true',
      });
      if (!result.ok)
        return fail(result.status, { channelForm: channelId, channelError: result.error });
      return { channelSaved: channelId };
    },

    async deleteChannel(event: ActionEvent) {
      await resolve(event);
      const form = await event.request.formData();
      const channelId = String(form.get('channelId') ?? '');
      const result = await deleteChannel(event.locals, channelId);
      if (!result.ok)
        return fail(result.status, { channelForm: channelId, channelError: result.error });
      return { channelDeleted: channelId };
    },

    async testChannel(event: ActionEvent) {
      await resolve(event);
      const form = await event.request.formData();
      const channelId = String(form.get('channelId') ?? '');
      const result = await testChannel(event.locals, channelId);
      if (!result.ok)
        return fail(result.status, { channelForm: channelId, channelError: result.error });
      return { channelTest: { channelId, ...result.data } };
    },
  };
}
