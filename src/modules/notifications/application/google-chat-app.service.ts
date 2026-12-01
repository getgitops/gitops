import { signToken, verifySignedToken } from '#lib/server/infra/tokens';
import type { Translate } from '#lib/server/infra/notifications/i18n';
import type { GoogleChatSpace } from '../infrastructure/google-chat/google-chat-api.client';


export const GOOGLE_CHAT_LINK_PATH = '/notifications/google-chat/link';

export const GOOGLE_CHAT_EVENTS_PATH = '/api/google-chat/events';

export const GOOGLE_CHAT_IDENTITY_PROVIDER = 'google-chat';

const GOOGLE_SSO_PROVIDER = 'google';

export const GOOGLE_CHAT_LINK_TTL_MS = 10 * 60 * 1000;
const LINK_PURPOSE = 'google-chat-link';
const SPACES_CACHE_MS = 60 * 1000;
const MEMBERSHIP_CONCURRENCY = 5;

export type GoogleChatLinkResult = 'linked' | 'taken' | 'invalid';

export type GoogleChatLinkRequest = { chatUserId: string; chatUserName: string | null };

export type GoogleChatSpacesView =
  { linked: false } | { linked: true; spaces: GoogleChatSpace[] } | { linked: true; error: true };

export type GoogleChatEvent = {
  type?: string;
  space?: { name?: string; type?: string; spaceType?: string; displayName?: string };
  user?: { name?: string; displayName?: string; type?: string };
  message?: { slashCommand?: { commandId?: string | number }; argumentText?: string };
  appCommandMetadata?: { appCommandId?: string | number; appCommandType?: string };
  isDialogEvent?: boolean;
  dialogEventType?: string;
  action?: { actionMethodName?: string };
  common?: {
    userLocale?: string;
    invokedFunction?: string;
    formInputs?: Record<string, { stringInputs?: { value?: string[] } }>;
  };
};

export type GoogleChatReply = Record<string, unknown>;

export type ConnectSpace = (
  userId: string,
  organizationId: string,
  input: { name: string; space: string; locale: string },
) => Promise<{ ok: true } | { ok: false; error: string }>;

/** Function names of the app's buttons and dialogs. */
const OPEN_CHANNEL_DIALOG = 'gitops.openChannelDialog';
const CONNECT_SPACE = 'gitops.connectSpace';
const LOCALES = ['es', 'en'] as const;
const MAX_NAME_LENGTH = 80;

export type GoogleChatAppDeps = {
  enabled: () => boolean;
  configured: () => boolean;
  api: {
    listSpaces(): Promise<GoogleChatSpace[]>;
    isMember(space: string, userId: string): Promise<boolean>;
  };
  identities: {
    externalIds(userId: string): Promise<Array<{ provider: string; providerId: string | null }>>;
    find(
      provider: string,
      providerId: string,
    ): Promise<{ id: string; username: string; disabled: boolean } | null>;
    link(
      userId: string,
      provider: string,
      providerId: string,
    ): Promise<'linked' | 'taken' | 'not_found'>;
  };

  access?: {
    organizationsFor(userId: string): Promise<Array<{ id: string; name: string }>>;
    canViewOrganization(userId: string, organizationId: string): Promise<boolean>;
    organizationName(organizationId: string): Promise<string | null>;
  };

  channels?: {
    organizationsWith(space: string): Promise<Array<{ organizationId: string; enabled: boolean }>>;
    disableSpace(space: string): Promise<number>;
    restoreSpace(space: string): Promise<number>;
  };
  translate: (locale: string | undefined) => Translate;
  absoluteUrl: (path: string) => string | null;
  secret: () => string;
  now?: () => number;
};

/** `users/123` → `123`; anything else (bots, malformed) → `null`. */
export function chatUserId(name: unknown): string | null {
  const match = typeof name === 'string' ? /^users\/(\d{1,40})$/.exec(name) : null;
  return match ? match[1] : null;
}

function isDirectMessage(space: GoogleChatEvent['space']): boolean {
  return space?.spaceType === 'DIRECT_MESSAGE' || space?.type === 'DM';
}

/** `/gitops <command>`: the first word of the arguments (`help` when there is none). */
function slashCommand(event: GoogleChatEvent): string | null {
  const isCommand =
    !!event.message?.slashCommand || event.appCommandMetadata?.appCommandType === 'SLASH_COMMAND';
  if (!isCommand) return null;
  const word = (event.message?.argumentText ?? '').trim().split(/\s+/)[0]?.toLowerCase();
  return word || 'help';
}

/** Card text is a small HTML subset: names and translations are escaped. */
function escapeGoogleChat(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** The translation of `key`, or `null` when there is none. */
function translated(t: Translate, key: string): string | null {
  const text = t(key);
  return text === key ? null : text;
}

/** Closes (or keeps, on error) the dialog with a message for the user. */
function dialogStatus(statusCode: 'OK' | 'INVALID_ARGUMENT', message?: string): GoogleChatReply {
  return {
    actionResponse: {
      type: 'DIALOG',
      dialogAction: {
        actionStatus: message ? { statusCode, userFacingMessage: message } : { statusCode },
      },
    },
  };
}

/**
 * The GitOps Google Chat app. Google signs every event it sends; the app answers in the chat,
 * hands out signed links that tie a Chat user to a GitOps account, and tells which spaces a GitOps
 * user may connect as alert channels: spaces the app is in **and** the user is a member of, both
 * checked with Google. A link never grants anything by itself.
 */
export class GoogleChatAppService {
  private readonly now: () => number;
  private readonly spacesCache = new Map<string, { at: number; view: GoogleChatSpacesView }>();

  constructor(private readonly deps: GoogleChatAppDeps) {
    this.now = deps.now ?? (() => Date.now());
  }

  active(): boolean {
    return this.deps.enabled() && this.deps.configured();
  }

  async handleEvent(
    event: GoogleChatEvent,
    hooks: { connect?: ConnectSpace } = {},
  ): Promise<GoogleChatReply> {
    const t = this.deps.translate(event.common?.userLocale);
    const space = typeof event.space?.name === 'string' ? event.space.name : null;
    const inSpace = !!space && !isDirectMessage(event.space);

    if (event.type === 'REMOVED_FROM_SPACE') {
      if (inSpace) await this.deps.channels?.disableSpace(space);
      return {};
    }
    if (!this.deps.enabled()) {
      const text = t('notifications.googleChatApp.disabled');
      return event.type === 'CARD_CLICKED' ? dialogStatus('OK', text) : { text };
    }
    if (event.type === 'ADDED_TO_SPACE' && inSpace) {
      await this.deps.channels?.restoreSpace(space);
    }
    if (event.type === 'CARD_CLICKED') return this.cardClicked(event, t, hooks);

    const command = slashCommand(event);
    if (command) return this.command(command, event, t, hooks);

    if (event.type !== 'ADDED_TO_SPACE' && event.type !== 'MESSAGE') return {};
    if (inSpace) return { text: t('notifications.googleChatApp.spaceHelp') };
    return this.linkReply(event, t);
  }

  /** In a direct message: the link that ties the Chat user to a GitOps account. */
  private async linkReply(event: GoogleChatEvent, t: Translate): Promise<GoogleChatReply> {
    const userId = chatUserId(event.user?.name);
    if (!userId || event.user?.type === 'BOT') return {};
    const linked = await this.deps.identities.find(GOOGLE_CHAT_IDENTITY_PROVIDER, userId);
    if (linked && !linked.disabled) {
      return {
        text: t('notifications.googleChatApp.alreadyLinked', { username: linked.username }),
      };
    }
    const url = this.deps.absoluteUrl(
      `${GOOGLE_CHAT_LINK_PATH}?token=${encodeURIComponent(
        signToken(
          LINK_PURPOSE,
          { chatUserId: userId, chatUserName: event.user?.displayName ?? null },
          { secret: this.deps.secret(), ttlMs: GOOGLE_CHAT_LINK_TTL_MS, now: this.now() },
        ),
      )}`,
    );
    if (!url) return { text: t('notifications.googleChatApp.noOrigin') };
    return {
      text: t('notifications.googleChatApp.linkPromptText'),
      cardsV2: [
        {
          cardId: 'gitops-link',
          card: {
            sections: [
              {
                widgets: [
                  {
                    textParagraph: {
                      text: escapeGoogleChat(t('notifications.googleChatApp.linkPromptText')),
                    },
                  },
                  {
                    buttonList: {
                      buttons: [
                        {
                          text: t('notifications.googleChatApp.linkLabel'),
                          onClick: { openLink: { url } },
                        },
                      ],
                    },
                  },
                ],
              },
            ],
          },
        },
      ],
    };
  }

  /** The GitOps user behind a Chat user: linked through the app, or through Google sign-in. */
  private async linkedUser(event: GoogleChatEvent) {
    const userId = chatUserId(event.user?.name);
    if (!userId || event.user?.type === 'BOT') return null;
    const user =
      (await this.deps.identities.find(GOOGLE_CHAT_IDENTITY_PROVIDER, userId)) ??
      (await this.deps.identities.find(GOOGLE_SSO_PROVIDER, userId));
    return user && !user.disabled ? user : null;
  }

  // --- /gitops ----------------------------------------------------------------------------

  private async command(
    command: string,
    event: GoogleChatEvent,
    t: Translate,
    hooks: { connect?: ConnectSpace },
  ): Promise<GoogleChatReply> {
    const viewer = event.user?.name;
    const reply = (body: GoogleChatReply) =>
      viewer ? { ...body, privateMessageViewer: { name: viewer } } : body;

    if (command === 'login') return reply(await this.linkReply(event, t));
    if (command === 'status') return reply(await this.status(event, t));
    if (command === 'channel') {
      const prepared = await this.prepareChannel(event, t, hooks);
      if ('reply' in prepared) {
        return event.isDialogEvent
          ? dialogStatus('OK', prepared.reply)
          : reply({ text: prepared.reply });
      }
      if (event.isDialogEvent && event.dialogEventType === 'REQUEST_DIALOG') {
        return this.channelDialog(prepared, t);
      }
      return reply({
        cardsV2: [
          {
            cardId: 'gitops-channel',
            card: {
              sections: [
                {
                  widgets: [
                    {
                      textParagraph: {
                        text: escapeGoogleChat(
                          t('notifications.googleChatApp.channelIntro', {
                            space: prepared.spaceName,
                          }),
                        ),
                      },
                    },
                    {
                      buttonList: {
                        buttons: [
                          {
                            text: t('notifications.googleChatApp.channelButton'),
                            onClick: {
                              action: { function: OPEN_CHANNEL_DIALOG, interaction: 'OPEN_DIALOG' },
                            },
                          },
                        ],
                      },
                    },
                  ],
                },
              ],
            },
          },
        ],
      });
    }
    return reply({ text: t('notifications.googleChatApp.help') });
  }

  private async status(event: GoogleChatEvent, t: Translate): Promise<GoogleChatReply> {
    const user = await this.linkedUser(event);
    if (!user) return { text: t('notifications.googleChatApp.status.notLinked') };
    const lines = [t('notifications.googleChatApp.status.linked', { username: user.username })];
    const space = event.space?.name;
    if (space && !isDirectMessage(event.space) && this.deps.channels && this.deps.access) {
      const names: string[] = [];
      for (const channel of await this.deps.channels.organizationsWith(space)) {
        if (!(await this.deps.access.canViewOrganization(user.id, channel.organizationId)))
          continue;
        const name = await this.deps.access.organizationName(channel.organizationId);
        if (name)
          names.push(
            channel.enabled ? name : `${name} (${t('notifications.googleChatApp.status.off')})`,
          );
      }
      lines.push(
        names.length
          ? t('notifications.googleChatApp.status.connected', { organizations: names.join(', ') })
          : t('notifications.googleChatApp.status.notConnected'),
      );
    }
    return { text: lines.join('\n') };
  }

  /**
   * What `/gitops channel` needs: a space (not a direct message), a linked GitOps user and the
   * organizations where they may create channels and the space is not connected yet.
   */
  private async prepareChannel(
    event: GoogleChatEvent,
    t: Translate,
    hooks: { connect?: ConnectSpace },
  ): Promise<
    | { reply: string }
    | {
        userId: string;
        space: string;
        spaceName: string;
        organizations: Array<{ id: string; name: string }>;
        locale: string;
      }
  > {
    const space = event.space?.name;
    if (!space || isDirectMessage(event.space)) {
      return { reply: t('notifications.googleChatApp.spaceOnly') };
    }
    if (!hooks.connect || !this.deps.access || !this.deps.channels) {
      return { reply: t('notifications.googleChatApp.spaceHelp') };
    }
    const user = await this.linkedUser(event);
    if (!user) return { reply: t('notifications.googleChatApp.notLinked') };
    const connected = new Set(
      (await this.deps.channels.organizationsWith(space)).map((channel) => channel.organizationId),
    );
    const organizations = (await this.deps.access.organizationsFor(user.id)).filter(
      (organization) => !connected.has(organization.id),
    );
    if (!organizations.length) {
      return {
        reply: t(
          connected.size
            ? 'notifications.googleChatApp.alreadyConnected'
            : 'notifications.googleChatApp.noOrganizations',
        ),
      };
    }
    const userLocale = event.common?.userLocale?.slice(0, 2);
    return {
      userId: user.id,
      space,
      spaceName: event.space?.displayName || space,
      organizations,
      locale: LOCALES.includes(userLocale as never) ? (userLocale as string) : 'en',
    };
  }

  private channelDialog(
    prepared: {
      spaceName: string;
      organizations: Array<{ id: string; name: string }>;
      locale: string;
    },
    t: Translate,
  ): GoogleChatReply {
    const widgets: unknown[] = [
      {
        textInput: {
          label: t('notifications.googleChatApp.dialog.name'),
          name: 'name',
          value: prepared.spaceName.slice(0, MAX_NAME_LENGTH),
        },
      },
      {
        selectionInput: {
          label: t('notifications.googleChatApp.dialog.locale'),
          name: 'locale',
          type: 'DROPDOWN',
          items: LOCALES.map((locale) => ({
            text: t(`notifications.channels.locales.${locale}`),
            value: locale,
            selected: locale === prepared.locale,
          })),
        },
      },
      {
        selectionInput: {
          label: t('notifications.googleChatApp.dialog.organization'),
          name: 'organization',
          type: 'DROPDOWN',
          items: prepared.organizations.map((organization, index) => ({
            text: organization.name,
            value: organization.id,
            selected: index === 0,
          })),
        },
      },
    ];
    return {
      actionResponse: {
        type: 'DIALOG',
        dialogAction: {
          dialog: {
            body: {
              header: { title: t('notifications.googleChatApp.dialog.title') },
              sections: [{ widgets }],
              fixedFooter: {
                primaryButton: {
                  text: t('notifications.googleChatApp.dialog.submit'),
                  onClick: { action: { function: CONNECT_SPACE } },
                },
              },
            },
          },
        },
      },
    };
  }

  private async cardClicked(
    event: GoogleChatEvent,
    t: Translate,
    hooks: { connect?: ConnectSpace },
  ): Promise<GoogleChatReply> {
    const invoked = event.common?.invokedFunction ?? event.action?.actionMethodName;
    if (event.dialogEventType === 'CANCEL_DIALOG') return dialogStatus('OK');
    if (invoked === OPEN_CHANNEL_DIALOG) {
      const prepared = await this.prepareChannel(event, t, hooks);
      if ('reply' in prepared) return dialogStatus('OK', prepared.reply);
      return this.channelDialog(prepared, t);
    }
    if (invoked !== CONNECT_SPACE) return {};

    const prepared = await this.prepareChannel(event, t, hooks);
    if ('reply' in prepared) return dialogStatus('OK', prepared.reply);
    const input = (key: string) =>
      event.common?.formInputs?.[key]?.stringInputs?.value?.[0]?.trim() ?? '';
    const name =
      input('name').slice(0, MAX_NAME_LENGTH) || prepared.spaceName.slice(0, MAX_NAME_LENGTH);
    const locale = LOCALES.includes(input('locale') as never) ? input('locale') : prepared.locale;
    const organization = prepared.organizations.find((item) => item.id === input('organization'));
    if (!organization) {
      return dialogStatus(
        'INVALID_ARGUMENT',
        t('notifications.googleChatApp.dialog.badOrganization'),
      );
    }
    const result = await hooks.connect!(prepared.userId, organization.id, {
      name,
      space: prepared.space,
      locale,
    });
    if (!result.ok) {
      return dialogStatus(
        'INVALID_ARGUMENT',
        t('notifications.googleChatApp.dialog.failed', {
          error: translated(t, `notifications.errors.${result.error}`) ?? result.error,
        }),
      );
    }
    return dialogStatus(
      'OK',
      t('notifications.googleChatApp.dialog.connected', { organization: organization.name }),
    );
  }


  readLinkRequest(token: string | null): GoogleChatLinkRequest | null {
    if (!token) return null;
    const data = verifySignedToken<GoogleChatLinkRequest>(LINK_PURPOSE, token, {
      secret: this.deps.secret(),
      now: this.now(),
    });
    if (!data || !chatUserId(`users/${String(data.chatUserId)}`)) return null;
    return {
      chatUserId: String(data.chatUserId),
      chatUserName: typeof data.chatUserName === 'string' ? data.chatUserName : null,
    };
  }

  async confirmLink(token: string | null, userId: string): Promise<GoogleChatLinkResult> {
    const request = this.readLinkRequest(token);
    if (!request) return 'invalid';
    const result = await this.deps.identities.link(
      userId,
      GOOGLE_CHAT_IDENTITY_PROVIDER,
      request.chatUserId,
    );
    this.spacesCache.delete(userId);
    return result === 'not_found' ? 'invalid' : result;
  }

  // --- spaces -----------------------------------------------------------------------------

  /** Google user ids of a GitOps user: linked through the app, or through Google sign-in. */
  private async chatIdsOf(userId: string): Promise<string[]> {
    const identities = await this.deps.identities.externalIds(userId);
    const ids = identities
      .filter(
        (entry) =>
          entry.provider === GOOGLE_CHAT_IDENTITY_PROVIDER ||
          entry.provider === GOOGLE_SSO_PROVIDER,
      )
      .map((entry) => entry.providerId)
      .filter((id): id is string => !!id && /^\d{1,40}$/.test(id));
    return [...new Set(ids)];
  }

  private async memberAs(space: string, ids: string[]): Promise<boolean> {
    for (const id of ids) {
      if (await this.deps.api.isMember(space, id).catch(() => false)) return true;
    }
    return false;
  }

  /** Spaces `userId` may connect: the app is in them and so is the user. Cached for a minute. */
  async spacesFor(userId: string): Promise<GoogleChatSpacesView> {
    const cached = this.spacesCache.get(userId);
    if (cached && this.now() - cached.at < SPACES_CACHE_MS) return cached.view;
    const ids = await this.chatIdsOf(userId);
    if (!ids.length) return { linked: false };
    let view: GoogleChatSpacesView;
    try {
      const spaces = await this.deps.api.listSpaces();
      const allowed: GoogleChatSpace[] = [];
      for (let start = 0; start < spaces.length; start += MEMBERSHIP_CONCURRENCY) {
        const batch = spaces.slice(start, start + MEMBERSHIP_CONCURRENCY);
        const members = await Promise.all(batch.map((space) => this.memberAs(space.name, ids)));
        batch.forEach((space, index) => members[index] && allowed.push(space));
      }
      allowed.sort((a, b) => a.displayName.localeCompare(b.displayName));
      view = { linked: true, spaces: allowed };
    } catch {
      // not cached: the next try asks Google again
      return { linked: true, error: true };
    }
    this.spacesCache.set(userId, { at: this.now(), view });
    return view;
  }

  /**
   * Whether `userId` may make `space` a channel destination: the app is configured and both the
   * app and the user are members. Checked on every create or destination change (API included).
   */
  async canUseSpace(userId: string, space: string): Promise<boolean> {
    if (!this.active()) return false;
    const ids = await this.chatIdsOf(userId);
    return ids.length > 0 && this.memberAs(space, ids);
  }
}
