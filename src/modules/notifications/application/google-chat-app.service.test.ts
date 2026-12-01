import { describe, expect, it } from 'vitest';
import {
  GOOGLE_CHAT_IDENTITY_PROVIDER,
  GoogleChatAppService,
  chatUserId,
  type GoogleChatAppDeps,
} from './google-chat-app.service';

const SECRET = 'test-secret';
const NOW = Date.parse('2026-12-01T10:00:00.000Z');

function fixture(overrides: Partial<GoogleChatAppDeps> = {}) {
  const identities = new Map<string, Array<{ provider: string; providerId: string }>>();
  const users = new Map([
    ['u1', { id: 'u1', username: 'ana', disabled: false }],
    ['u2', { id: 'u2', username: 'bob', disabled: false }],
  ]);
  const members: Record<string, string[]> = { 'spaces/AAA': ['111'], 'spaces/BBB': ['111', '222'] };
  let listCalls = 0;
  const spaceChannels: Array<{ space: string; organizationId: string; enabled: boolean }> = [];
  const spaceEvents: string[] = [];
  let now = NOW;
  let enabled = true;
  const deps: GoogleChatAppDeps = {
    enabled: () => enabled,
    configured: () => true,
    api: {
      async listSpaces() {
        listCalls += 1;
        return [
          { name: 'spaces/BBB', displayName: 'Beta', spaceType: 'SPACE' },
          { name: 'spaces/AAA', displayName: 'Alpha', spaceType: 'SPACE' },
          { name: 'spaces/CCC', displayName: 'Gamma', spaceType: 'SPACE' },
        ];
      },
      async isMember(space, userId) {
        return (members[space] ?? []).includes(userId);
      },
    },
    identities: {
      async externalIds(userId) {
        return identities.get(userId) ?? [];
      },
      async find(provider, providerId) {
        for (const [userId, entries] of identities) {
          if (entries.some((e) => e.provider === provider && e.providerId === providerId)) {
            return users.get(userId) ?? null;
          }
        }
        return null;
      },
      async link(userId, provider, providerId) {
        const owner = await deps.identities.find(provider, providerId);
        if (owner && owner.id !== userId) return 'taken';
        identities.set(userId, [...(identities.get(userId) ?? []), { provider, providerId }]);
        return 'linked';
      },
    },
    access: {
      async organizationsFor(userId) {
        return userId === 'u1'
          ? [
              { id: 'org-1', name: 'Kettu' },
              { id: 'org-2', name: 'Acme' },
            ]
          : [];
      },
      async canViewOrganization(userId, organizationId) {
        return userId === 'u1' && organizationId !== 'org-hidden';
      },
      async organizationName(id) {
        return (
          ({ 'org-1': 'Kettu', 'org-2': 'Acme', 'org-hidden': 'Hidden' } as Record<string, string>)[
            id
          ] ?? null
        );
      },
    },
    channels: {
      async organizationsWith(space) {
        return spaceChannels.filter((c) => c.space === space);
      },
      async disableSpace(space) {
        spaceEvents.push(`disable:${space}`);
        return 1;
      },
      async restoreSpace(space) {
        spaceEvents.push(`restore:${space}`);
        return 1;
      },
    },
    translate: () => (key, values) => (values ? `${key} ${JSON.stringify(values)}` : key),
    absoluteUrl: (path) => `https://gitops.example.com${path}`,
    secret: () => SECRET,
    now: () => now,
    ...overrides,
  };
  return {
    service: new GoogleChatAppService(deps),
    identities,
    listCalls: () => listCalls,
    spaceChannels,
    spaceEvents,
    advance: (ms: number) => (now += ms),
    disable: () => (enabled = false),
  };
}

const dm = (type: string, user = 'users/111') => ({
  type,
  space: { name: 'spaces/DM1', spaceType: 'DIRECT_MESSAGE' },
  user: { name: user, displayName: 'Ana García', type: 'HUMAN' },
});

function tokenFrom(text: unknown): string {
  const match = /token=([^"|>]+)/.exec(String(text ?? ''));
  if (!match) throw new Error(`no link in ${text}`);
  return decodeURIComponent(match[1]);
}

describe('GoogleChatAppService', () => {
  it('parses Chat user names', () => {
    expect(chatUserId('users/123')).toBe('123');
    expect(chatUserId('users/app')).toBeNull();
    expect(chatUserId('spaces/123')).toBeNull();
  });

  it('answers a direct message with a signed link that links the Chat user to the account', async () => {
    const f = fixture();
    const reply = await f.service.handleEvent(dm('MESSAGE'));
    expect(reply.text).toBe('notifications.googleChatApp.linkPromptText');
    const json = JSON.stringify(reply);
    expect(json).toContain('https://gitops.example.com/notifications/google-chat/link?token=');
    const token = tokenFrom(json);

    expect(f.service.readLinkRequest(token)).toEqual({
      chatUserId: '111',
      chatUserName: 'Ana García',
    });
    await expect(f.service.confirmLink(token, 'u1')).resolves.toBe('linked');
    expect(f.identities.get('u1')).toEqual([
      { provider: GOOGLE_CHAT_IDENTITY_PROVIDER, providerId: '111' },
    ]);
    // the same Chat user can't be linked to a second account
    await expect(f.service.confirmLink(token, 'u2')).resolves.toBe('taken');

    const again = await f.service.handleEvent(dm('ADDED_TO_SPACE'));
    expect(again.text).toContain('notifications.googleChatApp.alreadyLinked');
  });

  it('refuses tampered or expired links', async () => {
    const f = fixture();
    const token = tokenFrom(JSON.stringify(await f.service.handleEvent(dm('MESSAGE'))));
    await expect(f.service.confirmLink(`${token}x`, 'u1')).resolves.toBe('invalid');
    await expect(f.service.confirmLink(null, 'u1')).resolves.toBe('invalid');
    f.advance(11 * 60 * 1000);
    await expect(f.service.confirmLink(token, 'u1')).resolves.toBe('invalid');
  });

  it('explains how to connect a space, and says nothing on removal', async () => {
    const f = fixture();
    const space = { type: 'ADDED_TO_SPACE', space: { name: 'spaces/AAA', spaceType: 'SPACE' } };
    expect((await f.service.handleEvent(space)).text).toBe('notifications.googleChatApp.spaceHelp');
    await expect(f.service.handleEvent({ ...space, type: 'REMOVED_FROM_SPACE' })).resolves.toEqual(
      {},
    );
    await expect(f.service.handleEvent({ type: 'CARD_CLICKED' })).resolves.toEqual({});
    f.disable();
    expect((await f.service.handleEvent(dm('MESSAGE'))).text).toBe(
      'notifications.googleChatApp.disabled',
    );
  });

  it('offers only the spaces where both the app and the linked user are, and caches them', async () => {
    const f = fixture();
    await expect(f.service.spacesFor('u1')).resolves.toEqual({ linked: false });

    f.identities.set('u1', [{ provider: GOOGLE_CHAT_IDENTITY_PROVIDER, providerId: '111' }]);
    await expect(f.service.spacesFor('u1')).resolves.toEqual({
      linked: true,
      spaces: [
        { name: 'spaces/AAA', displayName: 'Alpha', spaceType: 'SPACE' },
        { name: 'spaces/BBB', displayName: 'Beta', spaceType: 'SPACE' },
      ],
    });
    await f.service.spacesFor('u1');
    expect(f.listCalls()).toBe(1);
    f.advance(61_000);
    await f.service.spacesFor('u1');
    expect(f.listCalls()).toBe(2);
  });

  it('accepts the Google sign-in identity as the Chat user', async () => {
    const f = fixture();
    f.identities.set('u2', [{ provider: 'google', providerId: '222' }]);
    await expect(f.service.canUseSpace('u2', 'spaces/BBB')).resolves.toBe(true);
    await expect(f.service.canUseSpace('u2', 'spaces/AAA')).resolves.toBe(false);
    // other providers say nothing about Google
    f.identities.set('u1', [{ provider: 'slack', providerId: '111' }]);
    await expect(f.service.canUseSpace('u1', 'spaces/AAA')).resolves.toBe(false);
  });

  it('allows no space while Google Chat is off', async () => {
    const f = fixture();
    f.identities.set('u1', [{ provider: GOOGLE_CHAT_IDENTITY_PROVIDER, providerId: '111' }]);
    await expect(f.service.canUseSpace('u1', 'spaces/AAA')).resolves.toBe(true);
    f.disable();
    await expect(f.service.canUseSpace('u1', 'spaces/AAA')).resolves.toBe(false);
  });

  it('reports Google being unreachable without caching it', async () => {
    let fail = true;
    const f = fixture({
      api: {
        async listSpaces() {
          if (fail) throw new Error('down');
          return [];
        },
        async isMember() {
          return false;
        },
      },
    });
    f.identities.set('u1', [{ provider: GOOGLE_CHAT_IDENTITY_PROVIDER, providerId: '111' }]);
    await expect(f.service.spacesFor('u1')).resolves.toEqual({ linked: true, error: true });
    fail = false;
    await expect(f.service.spacesFor('u1')).resolves.toEqual({ linked: true, spaces: [] });
  });

  describe('/gitops', () => {
    const inSpace = (argumentText: string, extra: Record<string, unknown> = {}) => ({
      type: 'MESSAGE',
      space: { name: 'spaces/AAA', spaceType: 'SPACE', displayName: 'Alertas prod' },
      user: { name: 'users/111', displayName: 'Ana', type: 'HUMAN' },
      message: { slashCommand: { commandId: '1' }, argumentText },
      common: { userLocale: 'es-ES' },
      ...extra,
    });
    const linkAna = (f: ReturnType<typeof fixture>) =>
      f.identities.set('u1', [{ provider: GOOGLE_CHAT_IDENTITY_PROVIDER, providerId: '111' }]);

    it('answers privately with the help, the link and the status', async () => {
      const f = fixture();
      const help = await f.service.handleEvent(inSpace(''));
      expect(help).toMatchObject({
        text: 'notifications.googleChatApp.help',
        privateMessageViewer: { name: 'users/111' },
      });
      const login = await f.service.handleEvent(inSpace('login'));
      expect(JSON.stringify(login)).toContain('/notifications/google-chat/link?token=');
      expect(login.privateMessageViewer).toEqual({ name: 'users/111' });

      expect((await f.service.handleEvent(inSpace('status'))).text).toBe(
        'notifications.googleChatApp.status.notLinked',
      );
      linkAna(f);
      f.spaceChannels.push(
        { space: 'spaces/AAA', organizationId: 'org-1', enabled: true },
        { space: 'spaces/AAA', organizationId: 'org-hidden', enabled: true },
      );
      const status = String((await f.service.handleEvent(inSpace('status'))).text);
      expect(status).toContain('status.linked');
      expect(status).toContain('Kettu');
      // organizations the user can't see are never named
      expect(status).not.toContain('Hidden');
    });

    it('needs a space and a linked user to connect a channel', async () => {
      const f = fixture();
      const connect = async () => ({ ok: true as const });
      expect(
        (
          await f.service.handleEvent(
            { ...inSpace('channel'), space: { name: 'spaces/DM1', spaceType: 'DIRECT_MESSAGE' } },
            { connect },
          )
        ).text,
      ).toBe('notifications.googleChatApp.spaceOnly');
      expect((await f.service.handleEvent(inSpace('channel'), { connect })).text).toBe(
        'notifications.googleChatApp.notLinked',
      );
    });

    it('opens a dialog with the organizations not connected yet, and connects from it', async () => {
      const f = fixture();
      linkAna(f);
      f.spaceChannels.push({ space: 'spaces/AAA', organizationId: 'org-1', enabled: true });
      const calls: unknown[] = [];
      const connect = async (...args: unknown[]) => {
        calls.push(args);
        return { ok: true as const };
      };

      // a command without dialog answers with a button that opens it
      const card = await f.service.handleEvent(inSpace('channel'), { connect });
      expect(JSON.stringify(card)).toContain('gitops.openChannelDialog');

      const dialog = await f.service.handleEvent(
        {
          ...inSpace('channel'),
          type: 'CARD_CLICKED',
          common: { userLocale: 'es', invokedFunction: 'gitops.openChannelDialog' },
          isDialogEvent: true,
          dialogEventType: 'REQUEST_DIALOG',
        },
        { connect },
      );
      const json = JSON.stringify(dialog);
      expect(json).toContain('"type":"DIALOG"');
      expect(json).toContain('Acme');
      // already connected there: not offered
      expect(json).not.toContain('org-1');
      expect(json).toContain('"value":"Alertas prod"');

      const submit = (organization: string) =>
        f.service.handleEvent(
          {
            ...inSpace('channel'),
            type: 'CARD_CLICKED',
            isDialogEvent: true,
            dialogEventType: 'SUBMIT_DIALOG',
            common: {
              userLocale: 'es',
              invokedFunction: 'gitops.connectSpace',
              formInputs: {
                name: { stringInputs: { value: ['#prod'] } },
                locale: { stringInputs: { value: ['en'] } },
                organization: { stringInputs: { value: [organization] } },
              },
            },
          },
          { connect },
        );
      // an organization not offered is refused, whatever the dialog sent
      expect(JSON.stringify(await submit('org-1'))).toContain('INVALID_ARGUMENT');
      expect(calls).toHaveLength(0);

      const done = await submit('org-2');
      expect(JSON.stringify(done)).toContain('"statusCode":"OK"');
      expect(calls).toEqual([
        ['u1', 'org-2', { name: '#prod', space: 'spaces/AAA', locale: 'en' }],
      ]);
    });

    it('reports a refused connection in the dialog', async () => {
      const f = fixture();
      linkAna(f);
      const reply = await f.service.handleEvent(
        {
          ...inSpace('channel'),
          type: 'CARD_CLICKED',
          isDialogEvent: true,
          dialogEventType: 'SUBMIT_DIALOG',
          common: {
            invokedFunction: 'gitops.connectSpace',
            formInputs: { organization: { stringInputs: { value: ['org-1'] } } },
          },
        },
        { connect: async () => ({ ok: false as const, error: 'space_not_allowed' }) },
      );
      expect(JSON.stringify(reply)).toContain('INVALID_ARGUMENT');
      expect(JSON.stringify(reply)).toContain('dialog.failed');
    });
  });

  it('disables the channels of a space the app leaves, and restores them when it is back', async () => {
    const f = fixture();
    const space = { name: 'spaces/AAA', spaceType: 'SPACE' };
    await f.service.handleEvent({ type: 'REMOVED_FROM_SPACE', space });
    await f.service.handleEvent({ type: 'ADDED_TO_SPACE', space });
    // direct messages have no channels
    await f.service.handleEvent({
      type: 'REMOVED_FROM_SPACE',
      space: { name: 'spaces/DM1', spaceType: 'DIRECT_MESSAGE' },
    });
    expect(f.spaceEvents).toEqual(['disable:spaces/AAA', 'restore:spaces/AAA']);
  });
});
