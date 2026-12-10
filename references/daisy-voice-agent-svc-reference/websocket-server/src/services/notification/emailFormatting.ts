import { Hotel } from '../../models/Hotel';
import { isEmailAddress } from '../../utils/emailAddress';
import { escapeHtml } from '../../utils/stringFormatter';
import { NotificationChatContent } from './types';

const SUBJECT_MAX_LENGTH = 120;
const FALLBACK_SUBJECT = 'Dextr alert';
const FOOTER_TEXT =
  'This is an automated alert from Dextr AI. Replies to this email are not read.';

/** Telegram HTML tags kept as-is in the email; any other tag is dropped. */
const ALLOWED_TAGS: Record<string, string> = {
  b: 'b',
  strong: 'b',
  i: 'i',
  em: 'i',
  u: 'u',
  ins: 'u',
  s: 's',
  strike: 's',
  del: 's',
  code: 'code',
  pre: 'pre',
};

export interface ChatEmail {
  subject: string;
  htmlBody: string;
  textBody: string;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

function linkOpenTag(href: string): string {
  return /^(https?:|mailto:|tel:)/i.test(href)
    ? `<a href="${escapeHtml(href)}">`
    : '<a>';
}

/** Line breaks become `<br>` outside `<pre>`; template indentation is dropped. */
function withLineBreaks(html: string): string {
  return html
    .split(/(<pre>[\s\S]*?<\/pre>)/)
    .map((part) =>
      part.startsWith('<pre>')
        ? part
        : part.replace(/^[ \t]+/gm, '').replace(/\r?\n/g, '<br>\n'),
    )
    .join('');
}

/**
 * Email HTML for a message in the Telegram HTML subset (b, i, u, s, a, code, pre).
 * Text is re-escaped and only those tags (and http/mailto/tel links) survive,
 * so guest-supplied text can't inject markup.
 */
export function htmlToEmailHtml(html: string): string {
  const tokens = html.match(/<\/?[a-zA-Z][^>]*>|[^<]+|</g) ?? [];
  let out = '';

  for (const token of tokens) {
    const tag = token.match(/^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>$/);
    if (!tag) {
      out += escapeHtml(decodeHtmlEntities(token));
      continue;
    }
    const closing = tag[1] === '/';
    const name = tag[2].toLowerCase();
    if (name === 'a') {
      const href = tag[3].match(/href\s*=\s*["']([^"']*)["']/i)?.[1] ?? '';
      out += closing ? '</a>' : linkOpenTag(decodeHtmlEntities(href));
      continue;
    }
    if (name === 'br') {
      out += '\n';
      continue;
    }
    const mapped = ALLOWED_TAGS[name];
    if (mapped) {
      out += closing ? `</${mapped}>` : `<${mapped}>`;
    }
  }
  return withLineBreaks(out);
}

/**
 * Email HTML for Telegram MarkdownV2. Escapes resolve to literal characters;
 * bold, italic, underline, strike, code and links map to HTML. Spoilers are shown as plain text.
 */
export function markdownV2ToEmailHtml(text: string): string {
  let out = '';
  let inFence = false;
  let inCode = false;
  const open = new Set<string>();
  const toggle = (tag: string) => {
    out += open.has(tag) ? `</${tag}>` : `<${tag}>`;
    if (open.has(tag)) open.delete(tag);
    else open.add(tag);
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (ch === '\\' && i + 1 < text.length) {
      out += escapeHtml(text[i + 1]);
      i++;
      continue;
    }
    if (text.startsWith('```', i)) {
      out += inFence ? '</pre>' : '<pre>';
      inFence = !inFence;
      i += 2;
      continue;
    }
    if (inFence) {
      out += escapeHtml(ch);
      continue;
    }
    if (ch === '`') {
      out += inCode ? '</code>' : '<code>';
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      out += escapeHtml(ch);
      continue;
    }
    if (ch === '[') {
      // Either part may hold escaped characters, such as `\)` in the URL.
      const link = text
        .slice(i)
        .match(/^\[((?:\\.|[^\]\\])*)\]\(((?:\\.|[^)\\])*)\)/);
      if (link) {
        const [label, href] = [link[1], link[2]].map((part) =>
          part.replace(/\\(.)/g, '$1'),
        );
        out += `${linkOpenTag(href)}${escapeHtml(label)}</a>`;
        i += link[0].length - 1;
        continue;
      }
    }
    if (text.startsWith('__', i)) {
      toggle('u');
      i++;
    } else if (text.startsWith('||', i)) {
      i++;
    } else if (ch === '*') {
      toggle('b');
    } else if (ch === '_') {
      toggle('i');
    } else if (ch === '~') {
      toggle('s');
    } else {
      out += escapeHtml(ch);
    }
  }
  for (const tag of [...open].reverse()) out += `</${tag}>`;
  if (inCode) out += '</code>';
  if (inFence) out += '</pre>';
  return withLineBreaks(out);
}

/** Email HTML for a chat message, whichever format the caller wrote it in. */
export function toEmailHtml(
  message: string,
  parseMode?: NotificationChatContent['parseMode'],
): string {
  if (parseMode === 'HTML') return htmlToEmailHtml(message);
  if (parseMode === 'MarkdownV2') return markdownV2ToEmailHtml(message);
  return withLineBreaks(escapeHtml(message));
}

/** Plain text of the email HTML this module produces. */
export function emailHtmlToText(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<br>\n?/g, '\n')
      .replace(/<a href="([^"]*)">([\s\S]*?)<\/a>/g, (_m, href, label) =>
        label === href ? label : `${label} (${href})`,
      )
      .replace(/<[^>]+>/g, ''),
  ).trim();
}

/** The first non-empty line of the text, without emoji, cut to fit a subject line. */
export function emailSubject(text: string): string {
  const firstLine =
    text
      .split('\n')
      .map((line) =>
        line
          .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '')
          .replace(/\s+/g, ' ')
          .trim(),
      )
      .find((line) => line.length > 0) ?? '';
  if (!firstLine) return FALLBACK_SUBJECT;
  return firstLine.length > SUBJECT_MAX_LENGTH
    ? `${firstLine.slice(0, SUBJECT_MAX_LENGTH - 1).trimEnd()}…`
    : firstLine;
}

/**
 * The email for a hotel chat message. Buttons, thread replies and forum topics
 * have no email equivalent and are left out.
 */
export function buildChatEmail(content: NotificationChatContent): ChatEmail {
  const body = toEmailHtml(content.message, content.parseMode);
  const textBody = emailHtmlToText(body);
  const htmlBody =
    '<!DOCTYPE html><html><body style="margin:0;padding:24px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#333333;">' +
    `<div>${body}</div>` +
    `<p style="margin-top:32px;font-size:12px;color:#999999;">${escapeHtml(FOOTER_TEXT)}</p>` +
    '</body></html>';
  return {
    subject: emailSubject(textBody),
    htmlBody,
    textBody: `${textBody}\n\n${FOOTER_TEXT}`,
  };
}

/** The addresses in a recipient column: one address or a comma-separated list. */
export function parseEmailRecipients(recipient: string): string[] {
  return recipient
    .split(/[,;]/)
    .map((address) => address.trim())
    .filter(Boolean);
}

export const CHAT_DESTINATION_FIELDS = [
  'telegram_check_in_group_id',
  'telegram_alerts_group_id',
  'telegram_transcript_group_id',
] as const;

/**
 * The first chat column of an email hotel that holds something other than an
 * email address or a comma-separated list of them, or null when all are
 * usable. Empty columns are fine (that stream is not sent).
 */
export function invalidEmailDestinationField(
  hotel: Partial<Pick<Hotel, (typeof CHAT_DESTINATION_FIELDS)[number]>>,
): (typeof CHAT_DESTINATION_FIELDS)[number] | null {
  return (
    CHAT_DESTINATION_FIELDS.find((field) => {
      const destination = hotel[field];
      if (!destination) return false;
      const addresses = parseEmailRecipients(destination);
      return addresses.length === 0 || !addresses.every(isEmailAddress);
    }) ?? null
  );
}

export function emailDestinationError(field: string): string {
  return `${field} must be an email address or a comma-separated list of them when notification_type is email`;
}
