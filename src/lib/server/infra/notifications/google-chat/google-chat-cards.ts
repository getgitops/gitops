import { truncateText } from '../chat-format';
import type { ChannelMessage } from '../chat-notification';

const HEADER_MAX = 200;
const TEXT_MAX = 2000;
const LABEL_MAX = 200;
const MAX_FIELDS = 30;
const MAX_CHANGES = 15;
const BUTTON_TEXT_MAX = 75;
const URL_MAX = 3000;
const FALLBACK_TEXT_MAX = 500;

export type DecoratedText = { decoratedText: { topLabel?: string; text: string; wrapText: true } };
export type TextParagraph = { textParagraph: { text: string } };
export type ButtonList = {
  buttonList: { buttons: Array<{ text: string; onClick: { openLink: { url: string } } }> };
};
export type GoogleChatWidget = DecoratedText | TextParagraph | ButtonList;
export type GoogleChatSection = { header?: string; widgets: GoogleChatWidget[] };

export type GoogleChatPayload = {
  text: string;
  cardsV2: Array<{
    cardId: string;
    card: { header: { title: string; subtitle?: string }; sections: GoogleChatSection[] };
  }>;
};

/**
 * Google Chat formats `textParagraph`, `decoratedText.text` and section headers as a small HTML
 * subset: event and user data are escaped so they can't add links or markup.
 */
export function escapeGoogleChatHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * The message `text` is not HTML: `<users/all>` would mention the whole space and `<url|text>`
 * would make a link. Angle brackets are swapped for look-alikes so data can't do either.
 */
export function neutralizeGoogleChatText(value: string): string {
  return value.replace(/</g, '‹').replace(/>/g, '›');
}

function html(value: string, max = TEXT_MAX): string {
  return escapeGoogleChatHtml(truncateText(value, max));
}

/** Plain text (header title and subtitle, top labels, button text): no markup is parsed. */
function plain(value: string, max: number): string {
  return truncateText(value.replace(/\s*\n\s*/g, ' '), max);
}

export function googleChatDate(iso: string): string | null {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return null;
  return `${new Date(time).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

const DEFAULT_LABELS = {
  date: 'Date',
  changes: 'Changes',
  before: 'Before',
  after: 'New',
  empty: 'empty',
};

function decorated(topLabel: string, text: string): DecoratedText {
  return {
    decoratedText: { topLabel: plain(topLabel, LABEL_MAX), text: html(text), wrapText: true },
  };
}

function changeWidget(
  change: NonNullable<ChannelMessage['changes']>[number],
  labels: NonNullable<ChannelMessage['labels']>,
): GoogleChatWidget {
  if (change.before === null && change.after === null) {
    return { textParagraph: { text: `<b>${html(change.label, LABEL_MAX)}</b>` } };
  }
  const value = (text: string | null) =>
    text === null ? `<i>${html(labels.empty, LABEL_MAX)}</i>` : html(text);
  return {
    textParagraph: {
      text: [
        `<b>${html(change.label, LABEL_MAX)}</b>`,
        `${html(labels.before, LABEL_MAX)}: ${value(change.before)}`,
        `${html(labels.after, LABEL_MAX)}: ${value(change.after)}`,
      ].join('<br>'),
    },
  };
}

/**
 * Cards v2 message of a Google Chat Incoming Webhook: header with the alert and the summary, where
 * and when, the changes of an update event, the fields, a "View in GitOps" button and the note.
 * `text` is a short fallback for notifications.
 */
export function buildGoogleChatPayload(message: ChannelMessage): GoogleChatPayload {
  const labels = message.labels ?? DEFAULT_LABELS;
  const header: { title: string; subtitle?: string } = {
    title: plain(message.title, HEADER_MAX),
  };
  if (message.summary && message.summary !== message.eventLabel) {
    header.subtitle = plain(message.summary, HEADER_MAX);
  } else if (message.eventLabel) {
    header.subtitle = plain(message.eventLabel, HEADER_MAX);
  }

  const sections: GoogleChatSection[] = [];

  const date = message.occurredAt ? googleChatDate(message.occurredAt) : null;
  const whereAndWhen = [
    message.organization ? decorated(message.organization.label, message.organization.name) : null,
    message.location ? decorated(message.location.label, message.location.name) : null,
    date ? decorated(labels.date, date) : null,
  ].filter((widget): widget is DecoratedText => widget !== null);
  if (whereAndWhen.length > 0) sections.push({ widgets: whereAndWhen });

  const changes = message.changes ?? [];
  if (changes.length > 0) {
    const widgets = changes.slice(0, MAX_CHANGES).map((change) => changeWidget(change, labels));
    if (changes.length > MAX_CHANGES) {
      widgets.push({ textParagraph: { text: `+${changes.length - MAX_CHANGES}` } });
    }
    sections.push({ header: html(labels.changes, LABEL_MAX), widgets });
  }

  const fields = message.fields.slice(0, MAX_FIELDS);
  if (fields.length > 0) {
    sections.push({ widgets: fields.map(({ label, value }) => decorated(label, value)) });
  }

  const closing: GoogleChatWidget[] = [];
  if (message.link && message.link.url.length <= URL_MAX) {
    closing.push({
      buttonList: {
        buttons: [
          {
            text: plain(message.link.label, BUTTON_TEXT_MAX),
            onClick: { openLink: { url: message.link.url } },
          },
        ],
      },
    });
  }
  if (message.note) closing.push({ textParagraph: { text: `<i>${html(message.note)}</i>` } });
  if (closing.length > 0) sections.push({ widgets: closing });

  // Google Chat refuses a card without sections
  if (sections.length === 0) {
    sections.push({ widgets: [{ textParagraph: { text: html(message.eventLabel || '—') } }] });
  }

  return {
    text: neutralizeGoogleChatText(truncateText(message.text, FALLBACK_TEXT_MAX)),
    cardsV2: [{ cardId: 'gitops-alert', card: { header, sections } }],
  };
}
