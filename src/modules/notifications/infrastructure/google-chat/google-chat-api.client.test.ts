import { generateKeyPairSync, createVerify } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebhookDeliveryError } from '#lib/server/infra/http/webhook-request';
import { buildGoogleChatPayload } from '#lib/server/infra/notifications/google-chat/google-chat-cards';
import { GoogleChatApiClient } from './google-chat-api.client';

const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const config = {
  clientEmail: 'gitops-chat@project.iam.gserviceaccount.com',
  privateKey: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  tokenUri: 'https://oauth2.googleapis.com/token',
  projectNumber: '792997111318',
};

type Call = { url: string; init?: RequestInit };

function fakeGoogle(routes: Record<string, (call: Call) => Response>) {
  const calls: Call[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    for (const [prefix, answer] of Object.entries(routes)) {
      if (url.startsWith(prefix)) return answer({ url, init });
    }
    return new Response('{}', { status: 404 });
  };
  return { fetch, calls };
}

const token = () =>
  new Response(JSON.stringify({ access_token: 'ya29.token', expires_in: 3600 }), { status: 200 });

describe('GoogleChatApiClient', () => {
  let now = Date.parse('2026-12-01T10:00:00.000Z');
  beforeEach(() => {
    now = Date.parse('2026-12-01T10:00:00.000Z');
  });

  it('mints the app token with a JWT signed by the service account and caches it', async () => {
    const google = fakeGoogle({ 'https://oauth2.googleapis.com/token': token });
    const client = new GoogleChatApiClient(
      () => config,
      google.fetch,
      () => now,
    );
    await expect(client.accessToken()).resolves.toBe('ya29.token');
    await client.accessToken();
    expect(google.calls).toHaveLength(1);

    const form = new URLSearchParams(String(google.calls[0].init?.body));
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    const [header, payload, signature] = String(form.get('assertion')).split('.');
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
    expect(claims).toMatchObject({
      iss: config.clientEmail,
      scope: 'https://www.googleapis.com/auth/chat.bot',
      aud: config.tokenUri,
    });
    expect(
      createVerify('RSA-SHA256')
        .update(`${header}.${payload}`)
        .verify(keys.publicKey, Buffer.from(signature, 'base64url')),
    ).toBe(true);

    // close to expiry: a new one
    now += 3600 * 1000;
    await client.accessToken();
    expect(google.calls).toHaveLength(2);
  });

  it('lists only spaces and checks memberships by user id', async () => {
    const google = fakeGoogle({
      'https://oauth2.googleapis.com/token': token,
      'https://chat.googleapis.com/v1/spaces?': () =>
        new Response(
          JSON.stringify({
            spaces: [
              { name: 'spaces/AAA', displayName: 'Alerts', spaceType: 'SPACE' },
              { name: 'spaces/DM1', spaceType: 'DIRECT_MESSAGE' },
            ],
          }),
        ),
      'https://chat.googleapis.com/v1/spaces/AAA/members/111': () =>
        new Response(
          JSON.stringify({ state: 'JOINED', member: { name: 'users/111', type: 'HUMAN' } }),
        ),
      'https://chat.googleapis.com/v1/spaces/AAA/members/222': () =>
        new Response('{}', { status: 404 }),
    });
    const client = new GoogleChatApiClient(
      () => config,
      google.fetch,
      () => now,
    );
    await expect(client.listSpaces()).resolves.toEqual([
      { name: 'spaces/AAA', displayName: 'Alerts', spaceType: 'SPACE' },
    ]);
    await expect(client.isMember('spaces/AAA', '111')).resolves.toBe(true);
    await expect(client.isMember('spaces/AAA', '222')).resolves.toBe(false);
    const listed = google.calls.find((call) => call.url.includes('/v1/spaces?'));
    expect(new Headers(listed?.init?.headers).get('authorization')).toBe('Bearer ya29.token');
  });

  describe('createMessage', () => {
    beforeEach(() => vi.useFakeTimers({ now: Date.parse('2026-12-01T10:00:00.000Z') }));
    afterEach(() => vi.useRealTimers());

    const payload = buildGoogleChatPayload({
      title: 'Alert',
      summary: 's',
      eventLabel: 'e',
      fields: [],
      link: null,
      suppressed: 0,
      text: 'Alert',
      test: false,
    });

    it('posts the card as the app, in the alert thread', async () => {
      const google = fakeGoogle({
        'https://oauth2.googleapis.com/token': token,
        'https://chat.googleapis.com/v1/spaces/AAA/messages': () => new Response('{}'),
      });
      const client = new GoogleChatApiClient(
        () => config,
        google.fetch,
        () => now,
      );
      await client.createMessage('spaces/AAA', payload, { threadKey: 'gitops-alert-1' });
      const sent = google.calls[1];
      expect(sent.url).toBe(
        'https://chat.googleapis.com/v1/spaces/AAA/messages?threadKey=gitops-alert-1',
      );
      expect(new Headers(sent.init?.headers).get('authorization')).toBe('Bearer ya29.token');
      expect(JSON.parse(String(sent.init?.body))).toEqual(payload);
    });

    it('reports a refused key as a permanent failure and Google errors as delivery errors', async () => {
      const refused = fakeGoogle({
        'https://oauth2.googleapis.com/token': () => new Response('{}', { status: 400 }),
      });
      const error = await new GoogleChatApiClient(
        () => config,
        refused.fetch,
        () => now,
      )
        .createMessage('spaces/AAA', payload, {})
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(WebhookDeliveryError);
      expect(error).toMatchObject({ status: 400, retryable: false });

      const gone = fakeGoogle({
        'https://oauth2.googleapis.com/token': token,
        'https://chat.googleapis.com/v1/spaces/AAA/messages': () =>
          new Response('{}', { status: 403 }),
      });
      const forbidden = await new GoogleChatApiClient(
        () => config,
        gone.fetch,
        () => now,
      )
        .createMessage('spaces/AAA', payload, {})
        .catch((caught: unknown) => caught);
      expect(forbidden).toMatchObject({ status: 403, retryable: false });
    });
  });
});
