import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  WebhookDeliveryError,
  isRetryableWebhookError,
  webhookRetryAfter,
} from '../../http/webhook-request';
import type { FetchLike } from '../../http/guarded-fetch';
import { ChatNotification, type ChannelMessage } from '../chat-notification';
import { DeliveryQueue } from '../delivery-queue';
import {
  buildGoogleChatPayload,
  escapeGoogleChatHtml,
  googleChatDate,
  neutralizeGoogleChatText,
} from './google-chat-cards';
import {
  createGoogleChatTransport,
  googleChatSendUrl,
  validateGoogleChatWebhookUrl,
} from './google-chat.transport';

const NOW = new Date('2026-11-25T10:00:00.000Z');
const HOOK = 'https://chat.googleapis.com/v1/spaces/AAAA1234/messages?key=KEY&token=TOKEN';

const message: ChannelMessage = {
  title: 'Críticas en producción',
  summary: '3 critical, 5 high',
  eventLabel: 'Analysis completed',
  fields: [
    { label: 'Tool', value: 'Trivy' },
    { label: 'Project', value: 'payments' },
  ],
  link: { url: 'https://gitops.example.com/org/acme/projects/payments', label: 'View in GitOps' },
  suppressed: 0,
  text: '[GitOps] Críticas en producción: 3 critical, 5 high',
  test: false,
};

type Captured = { url: string; init: RequestInit; body: unknown };

function recordingFetch(statuses: Array<number | 'network'> = []) {
  const calls: Captured[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(String(init.body)) });
    const next = statuses.shift() ?? 200;
    if (next === 'network') throw new Error('ECONNRESET');
    return new Response('ok', { status: next, headers: { 'retry-after': '2' } });
  };
  return { fetch, calls };
}

function notification(body: ChannelMessage = message) {
  return new ChatNotification({ channel: 'google-chat', destination: HOOK, message: body });
}

describe('Google Chat Cards v2 payload', () => {
  it('has the alert, the summary, where and when, the fields and the button', () => {
    expect(
      buildGoogleChatPayload({
        ...message,
        occurredAt: '2026-11-26T08:49:41.000Z',
        location: { label: 'Project', name: 'payments' },
        organization: { label: 'Organization', name: 'acme' },
        fields: [{ label: 'Tool', value: 'Trivy' }],
      }),
    ).toEqual({
      text: '[GitOps] Críticas en producción: 3 critical, 5 high',
      cardsV2: [
        {
          cardId: 'gitops-alert',
          card: {
            header: { title: 'Críticas en producción', subtitle: '3 critical, 5 high' },
            sections: [
              {
                widgets: [
                  { decoratedText: { topLabel: 'Organization', text: 'acme', wrapText: true } },
                  { decoratedText: { topLabel: 'Project', text: 'payments', wrapText: true } },
                  {
                    decoratedText: {
                      topLabel: 'Date',
                      text: '2026-11-26 08:49 UTC',
                      wrapText: true,
                    },
                  },
                ],
              },
              {
                widgets: [{ decoratedText: { topLabel: 'Tool', text: 'Trivy', wrapText: true } }],
              },
              {
                widgets: [
                  {
                    buttonList: {
                      buttons: [
                        {
                          text: 'View in GitOps',
                          onClick: {
                            openLink: {
                              url: 'https://gitops.example.com/org/acme/projects/payments',
                            },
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
  });

  it('uses the event label as subtitle when the summary says the same', () => {
    const payload = buildGoogleChatPayload({ ...message, summary: 'Analysis completed' });
    expect(payload.cardsV2[0].card.header).toEqual({
      title: 'Críticas en producción',
      subtitle: 'Analysis completed',
    });
  });

  it('lists the changes of an update event with the translated labels', () => {
    const payload = buildGoogleChatPayload({
      ...message,
      fields: [],
      link: null,
      labels: {
        date: 'Fecha',
        changes: 'Cambios',
        before: 'Anterior',
        after: 'Nuevo',
        empty: 'vacío',
      },
      changes: [
        { label: 'Name', before: 'old', after: 'new' },
        { label: 'Description', before: null, after: 'text' },
        { label: 'Settings', before: null, after: null },
      ],
    });
    expect(payload.cardsV2[0].card.sections).toEqual([
      {
        header: 'Cambios',
        widgets: [
          { textParagraph: { text: '<b>Name</b><br>Anterior: old<br>Nuevo: new' } },
          {
            textParagraph: { text: '<b>Description</b><br>Anterior: <i>vacío</i><br>Nuevo: text' },
          },
          { textParagraph: { text: '<b>Settings</b>' } },
        ],
      },
    ]);
  });

  it('escapes user and event data so it cannot add markup, links or mentions', () => {
    const payload = buildGoogleChatPayload({
      ...message,
      title: '<users/all> alert',
      text: '<users/all> <https://evil.example|click>',
      fields: [{ label: 'Name', value: '<a href="https://evil.example">x</a> & <b>y</b>' }],
      changes: [{ label: '<b>L</b>', before: '<i>a</i>', after: null }],
      note: '2 more <skipped>',
      link: null,
    });
    const json = JSON.stringify(payload);
    expect(json).not.toContain('<a href');
    expect(payload.text).not.toContain('<users/all>');
    expect(payload.text).toBe('‹users/all› ‹https://evil.example|click›');
    const [changes, fields, note] = payload.cardsV2[0].card.sections;
    expect(changes.widgets[0]).toEqual({
      textParagraph: {
        text: '<b>&lt;b&gt;L&lt;/b&gt;</b><br>Before: &lt;i&gt;a&lt;/i&gt;<br>New: <i>empty</i>',
      },
    });
    expect(fields.widgets[0]).toEqual({
      decoratedText: {
        topLabel: 'Name',
        text: '&lt;a href="https://evil.example"&gt;x&lt;/a&gt; &amp; &lt;b&gt;y&lt;/b&gt;',
        wrapText: true,
      },
    });
    expect(note.widgets[0]).toEqual({ textParagraph: { text: '<i>2 more &lt;skipped&gt;</i>' } });
    // the header title is plain text: Google Chat does not parse it
    expect(payload.cardsV2[0].card.header.title).toBe('<users/all> alert');
    expect(escapeGoogleChatHtml('a&b')).toBe('a&amp;b');
    expect(neutralizeGoogleChatText('<x>')).toBe('‹x›');
  });

  it('respects the length limits and caps the fields', () => {
    const payload = buildGoogleChatPayload({
      ...message,
      title: 'x'.repeat(400),
      fields: Array.from({ length: 40 }, (_, i) => ({ label: `F${i}`, value: 'v'.repeat(5000) })),
    });
    const { header, sections } = payload.cardsV2[0].card;
    expect(Array.from(header.title)).toHaveLength(200);
    expect(header.title.endsWith('…')).toBe(true);
    const fields = sections[0].widgets as Array<{ decoratedText: { text: string } }>;
    expect(fields).toHaveLength(30);
    for (const field of fields) expect(field.decoratedText.text.length).toBeLessThanOrEqual(2000);
  });

  it('leaves the button out without a link and never sends a card without sections', () => {
    const payload = buildGoogleChatPayload({ ...message, fields: [], link: null });
    expect(JSON.stringify(payload)).not.toContain('buttonList');
    expect(payload.cardsV2[0].card.sections).toEqual([
      { widgets: [{ textParagraph: { text: 'Analysis completed' } }] },
    ]);
  });

  it('formats the date in UTC', () => {
    expect(googleChatDate('2026-11-26T08:49:41.000Z')).toBe('2026-11-26 08:49 UTC');
    expect(googleChatDate('not a date')).toBeNull();
  });
});

describe('Google Chat transport', () => {
  it('posts the Cards v2 body as JSON to the webhook', async () => {
    const { fetch, calls } = recordingFetch();
    await createGoogleChatTransport({ fetch }).send(notification());
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(HOOK);
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.redirect).toBe('manual');
    expect(new Headers(calls[0].init.headers).get('content-type')).toBe('application/json');
    expect(calls[0].body).toEqual(buildGoogleChatPayload(message));
  });

  it('threads the messages of one alert', async () => {
    const { fetch, calls } = recordingFetch();
    await createGoogleChatTransport({ fetch }).send(
      notification({ ...message, alert: { id: 'alert-1', name: 'x' } }),
    );
    const url = new URL(calls[0].url);
    expect(url.searchParams.get('key')).toBe('KEY');
    expect(url.searchParams.get('token')).toBe('TOKEN');
    expect(url.searchParams.get('threadKey')).toBe('gitops-alert-alert-1');
    expect(url.searchParams.get('messageReplyOption')).toBe('REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD');
  });

  it('replaces thread parameters stored in the destination', () => {
    const url = new URL(googleChatSendUrl(`${HOOK}&threadKey=other`, undefined));
    expect(url.searchParams.has('threadKey')).toBe(false);
  });

  it('is not a signed channel type', () => {
    expect(createGoogleChatTransport().signed).toBeFalsy();
  });

  it.each([
    HOOK,
    'https://CHAT.googleapis.com/v1/spaces/AAAA_b-1/messages?key=k&token=t',
    `${HOOK}&threadKey=x&messageReplyOption=REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD`,
  ])('accepts %s', (url) => {
    expect(createGoogleChatTransport().validateDestination(url)).toMatchObject({ ok: true });
  });

  it.each([
    ['https://chat.googleapis.com.evil.com/v1/spaces/A/messages?key=k&token=t', 'host_not_allowed'],
    ['https://evil.com/v1/spaces/A/messages?key=k&token=t', 'host_not_allowed'],
    ['https://googleapis.com/v1/spaces/A/messages?key=k&token=t', 'host_not_allowed'],
    ['http://chat.googleapis.com/v1/spaces/A/messages?key=k&token=t', 'not_https'],
    ['https://u:p@chat.googleapis.com/v1/spaces/A/messages?key=k&token=t', 'credentials'],
    ['https://142.250.0.1/v1/spaces/A/messages?key=k&token=t', 'ip_address'],
    ['https://[::1]/v1/spaces/A/messages?key=k&token=t', 'ip_address'],
    ['https://chat.googleapis.com:8443/v1/spaces/A/messages?key=k&token=t', 'port'],
    ['https://chat.googleapis.com/v1/users/A/messages?key=k&token=t', 'path_not_allowed'],
    ['https://chat.googleapis.com/v1/spaces/A/members?key=k&token=t', 'path_not_allowed'],
    ['https://chat.googleapis.com/v1/spaces/A/messages?key=k', 'path_not_allowed'],
    ['https://chat.googleapis.com/v1/spaces/A/messages?token=t', 'path_not_allowed'],
    ['https://chat.googleapis.com/v1/spaces/A/messages?key=k&token=t&x=1', 'path_not_allowed'],
    ['not a url', 'invalid_url'],
    ['', 'invalid_url'],
  ])('refuses %s (%s)', (url, error) => {
    expect(validateGoogleChatWebhookUrl(url)).toEqual({ ok: false, error });
  });

  it('does not follow redirects: a 3xx is a permanent failure', async () => {
    const { fetch, calls } = recordingFetch([302]);
    const error = await createGoogleChatTransport({ fetch })
      .send(notification())
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(WebhookDeliveryError);
    expect(error).toMatchObject({ status: 302, retryable: false, reason: 'redirect' });
    expect(calls).toHaveLength(1);
  });

  describe('timeout', () => {
    beforeEach(() => vi.useFakeTimers({ now: NOW }));
    afterEach(() => vi.useRealTimers());

    it('aborts after 5 s and reports a retryable timeout', async () => {
      const fetch: FetchLike = (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        });
      const sent = createGoogleChatTransport({ fetch })
        .send(notification())
        .catch((caught: unknown) => caught);
      await vi.advanceTimersByTimeAsync(5_000);
      const error = await sent;
      expect(error).toBeInstanceOf(WebhookDeliveryError);
      expect(error).toMatchObject({ status: null, retryable: true, reason: 'timeout' });
    });
  });
});

describe('Google Chat delivery retries (DeliveryQueue + withRetry)', () => {
  beforeEach(() => vi.useFakeTimers({ now: NOW }));
  afterEach(() => vi.useRealTimers());

  function queueFor(fetch: FetchLike) {
    const transport = createGoogleChatTransport({ fetch });
    const outcomes: Array<{ sent: boolean; error?: unknown }> = [];
    const queue = new DeliveryQueue<ChatNotification>({
      send: (item) => transport.send(item),
      retry: { isRetryable: isRetryableWebhookError, retryAfterMs: webhookRetryAfter, jitter: 0 },
      logger: { warn: () => {}, error: () => {}, debug: () => {} },
      label: { prefix: '[channels]', noun: 'message', plural: 'messages' },
      onSettled: (_item, outcome) => outcomes.push(outcome),
    });
    return { queue, outcomes };
  }

  it('retries 5xx and network errors with backoff', async () => {
    const { fetch, calls } = recordingFetch([503, 'network', 200]);
    const { queue } = queueFor(fetch);
    const sent = queue.enqueue(notification());
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(calls).toHaveLength(3);
    await expect(sent).resolves.toBe(true);
  });

  it('honors Retry-After on 429', async () => {
    const { fetch, calls } = recordingFetch([429, 200]);
    const { queue } = queueFor(fetch);
    const sent = queue.enqueue(notification());
    await vi.advanceTimersByTimeAsync(1_999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);
    await expect(sent).resolves.toBe(true);
  });

  it.each([400, 403, 404])('gives up at once on HTTP %s (permanent)', async (status) => {
    const { fetch, calls } = recordingFetch([status, 200]);
    const { queue, outcomes } = queueFor(fetch);
    const sent = queue.enqueue(notification());
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(sent).resolves.toBe(false);
    expect(calls).toHaveLength(1);
    expect(outcomes).toEqual([{ sent: false, error: expect.objectContaining({ status }) }]);
    expect((outcomes[0].error as WebhookDeliveryError).summary).toBe(`HTTP ${status}`);
  });
});

describe('Google Chat transport with the GitOps Chat app', () => {
  function appSender(configured = true) {
    const sent: Array<{ space: string; payload: unknown; params: Record<string, string> }> = [];
    return {
      sent,
      app: {
        configured: () => configured,
        async send(space: string, payload: unknown, params: Record<string, string>) {
          sent.push({ space, payload, params });
        },
      },
    };
  }

  it('accepts a space name only while the app is configured, and stores it as is', () => {
    const { app } = appSender();
    expect(
      createGoogleChatTransport({ app }).validateDestination('spaces/AAQAGG1o3Rw'),
    ).toMatchObject({
      ok: true,
      destination: 'spaces/AAQAGG1o3Rw',
    });
    expect(
      createGoogleChatTransport({ app: appSender(false).app }).validateDestination('spaces/AAQ'),
    ).toEqual({ ok: false, error: 'app_not_configured' });
    expect(createGoogleChatTransport().validateDestination('spaces/AAQ')).toEqual({
      ok: false,
      error: 'app_not_configured',
    });
    for (const bad of ['spaces/', 'spaces/a/b', 'spaces/../x', 'users/123']) {
      expect(createGoogleChatTransport({ app }).validateDestination(bad)).toMatchObject({
        ok: false,
      });
    }
  });

  it('posts to a space through the app, threaded by alert, and never through fetch', async () => {
    const { app, sent } = appSender();
    const { fetch, calls } = recordingFetch();
    await createGoogleChatTransport({ fetch, app }).send(
      new ChatNotification({
        channel: 'google-chat',
        destination: 'spaces/AAQ',
        message: { ...message, alert: { id: 'a1', name: 'x' } },
      }),
    );
    expect(calls).toHaveLength(0);
    expect(sent).toEqual([
      {
        space: 'spaces/AAQ',
        payload: buildGoogleChatPayload({ ...message, alert: { id: 'a1', name: 'x' } }),
        params: {
          threadKey: 'gitops-alert-a1',
          messageReplyOption: 'REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD',
        },
      },
    ]);
  });
});
