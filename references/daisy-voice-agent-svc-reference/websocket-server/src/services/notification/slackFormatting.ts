import { ChatAction, NotificationChatContent } from './types';

/** Slack caps a message's text at 40,000 characters. */
export const SLACK_MAX_TEXT_LENGTH = 35000;
/** A `section` block's text is limited to 3,000 characters. */
export const SLACK_SECTION_MAX_LENGTH = 3000;
/** A button's `value` is limited to 2,000 characters. */
const SLACK_BUTTON_VALUE_MAX_LENGTH = 2000;
/** A button's label is limited to 75 characters. */
const SLACK_BUTTON_TEXT_MAX_LENGTH = 75;

export const SLACK_ACTION_ID_PREFIX = 'daisy_action';

/**
 * Slack treats `&`, `<` and `>` as control characters, so they are always sent
 * as entities. This also keeps guest-supplied text from becoming a mention or link.
 */
export function escapeSlackText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Characters that would end a Slack `<url|text>` link early. */
function escapeSlackUrl(url: string): string {
  return url
    .replace(/&/g, '&amp;')
    .replace(/</g, '%3C')
    .replace(/>/g, '%3E')
    .replace(/\|/g, '%7C');
}

/**
 * Converts the Telegram HTML subset (b, i, u, s, a, code, pre) to Slack mrkdwn.
 * Text is escaped so guest-supplied characters stay literal.
 */
export function htmlToSlackMrkdwn(html: string): string {
  const tokens = html.match(/<\/?[a-zA-Z][^>]*>|[^<]+|</g) ?? [];
  let inPre = false;
  let out = '';

  for (const token of tokens) {
    const tag = token.match(/^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>$/);
    if (!tag) {
      out += escapeSlackText(decodeHtmlEntities(token));
      continue;
    }

    const closing = tag[1] === '/';
    const name = tag[2].toLowerCase();
    switch (name) {
      case 'b':
      case 'strong':
        out += '*';
        break;
      case 'i':
      case 'em':
        out += '_';
        break;
      case 's':
      case 'strike':
      case 'del':
        out += '~';
        break;
      case 'code':
        if (!inPre) {
          out += '`';
        }
        break;
      case 'pre':
        out += '\n```\n';
        inPre = !closing;
        break;
      case 'a':
        if (closing) {
          out += '>';
        } else {
          const href = tag[3].match(/href\s*=\s*["']([^"']*)["']/i)?.[1] ?? '';
          out += `<${escapeSlackUrl(decodeHtmlEntities(href))}|`;
        }
        break;
      default:
        break;
    }
  }
  return stripLineIndentation(out);
}

/**
 * Telegram ignores leading whitespace in HTML, so templates are often indented.
 * Slack would show that indentation, so it is removed outside code blocks.
 */
function stripLineIndentation(mrkdwn: string): string {
  return mrkdwn
    .split('```')
    .map((part, index) =>
      index % 2 === 1 ? part : part.replace(/^[ \t]+/gm, ''),
    )
    .join('```');
}

/**
 * Converts Telegram MarkdownV2 to Slack mrkdwn. Escapes are resolved to literal
 * characters; bold, italic, strike, code and links map to their Slack forms.
 * Underline and spoiler have no Slack equivalent and are dropped.
 */
export function markdownV2ToSlackMrkdwn(text: string): string {
  let out = '';
  let inFence = false;
  let inCode = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (ch === '\\' && i + 1 < text.length) {
      out += inFence || inCode ? text[i + 1] : escapeSlackText(text[i + 1]);
      i++;
      continue;
    }
    if (text.startsWith('```', i)) {
      inFence = !inFence;
      out += '```';
      i += 2;
      continue;
    }
    if (inFence) {
      out += escapeSlackText(ch);
      continue;
    }
    if (ch === '`') {
      inCode = !inCode;
      out += ch;
      continue;
    }
    if (inCode) {
      out += escapeSlackText(ch);
      continue;
    }
    if (ch === '[') {
      const link = text.slice(i).match(/^\[([^\]]*)\]\(([^)]*)\)/);
      if (link) {
        out += `<${escapeSlackUrl(link[2])}|${escapeSlackText(link[1])}>`;
        i += link[0].length - 1;
        continue;
      }
    }
    if (ch === '*') {
      out += '*';
    } else if (ch === '~') {
      out += '~';
    } else if (text.startsWith('__', i) || text.startsWith('||', i)) {
      i++;
    } else if (ch === '_') {
      out += '_';
    } else {
      out += escapeSlackText(ch);
    }
  }
  return out;
}

/**
 * Plain text of what a person typed in Slack: mentions and links are reduced to
 * their readable form and entities are decoded, so it can be sent on as an SMS.
 */
export function slackTextToPlain(text: string): string {
  return text
    .replace(/<@[UW][A-Z0-9]+(?:\|[^>]*)?>/g, '')
    .replace(/<#[A-Z0-9]+\|([^>]*)>/g, '#$1')
    .replace(/<#[A-Z0-9]+>/g, '')
    .replace(/<!([^>|]+)(?:\|([^>]*))?>/g, (_match, command, label) =>
      label ? label : `@${command}`,
    )
    .replace(/<([^>|]+)\|([^>]*)>/g, '$2')
    .replace(/<([^>]+)>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim();
}

/** Slack mrkdwn for a chat message, whichever format the caller wrote it in. */
export function toSlackMrkdwn(
  message: string,
  parseMode?: NotificationChatContent['parseMode'],
): string {
  if (parseMode === 'HTML') {
    return htmlToSlackMrkdwn(message);
  }
  if (parseMode === 'MarkdownV2') {
    return markdownV2ToSlackMrkdwn(message);
  }
  return escapeSlackText(message);
}

export function truncateForSlack(mrkdwn: string): string {
  if (mrkdwn.length <= SLACK_MAX_TEXT_LENGTH) {
    return mrkdwn;
  }
  return `${mrkdwn.slice(0, SLACK_MAX_TEXT_LENGTH)}\n…(truncated)`;
}

/** Splits text on line breaks into pieces that fit a `section` block. */
export function splitIntoSections(
  mrkdwn: string,
  maxLength = SLACK_SECTION_MAX_LENGTH,
): string[] {
  const chunks: string[] = [];
  let current = '';
  for (const line of mrkdwn.split('\n')) {
    let remaining = line;
    while (remaining.length > maxLength) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      chunks.push(remaining.slice(0, maxLength));
      remaining = remaining.slice(maxLength);
    }
    const candidate = current ? `${current}\n${remaining}` : remaining;
    if (candidate.length > maxLength) {
      chunks.push(current);
      current = remaining;
    } else {
      current = candidate;
    }
  }
  if (current || chunks.length === 0) {
    chunks.push(current);
  }
  return chunks.map((chunk) => chunk || ' ');
}

export interface SlackMessageBody {
  /** Plain fallback for notifications, and the message itself when there are no buttons. */
  text: string;
  /** Present only when the message has buttons. */
  blocks?: object[];
}

/**
 * One `actions` block per button row. A click comes back as a `block_actions`
 * interaction whose action `value` is the button's `data`.
 */
export function buildActionBlocks(actions: ChatAction[][]): object[] {
  return actions.map((row, rowIndex) => ({
    type: 'actions',
    elements: row.map((action, index) => ({
      type: 'button',
      action_id: `${SLACK_ACTION_ID_PREFIX}_${rowIndex}_${index}`,
      text: {
        type: 'plain_text',
        text: action.text.slice(0, SLACK_BUTTON_TEXT_MAX_LENGTH),
        emoji: true,
      },
      value: action.data.slice(0, SLACK_BUTTON_VALUE_MAX_LENGTH),
    })),
  }));
}

export function buildSlackMessage(
  content: NotificationChatContent,
): SlackMessageBody {
  const text = truncateForSlack(
    toSlackMrkdwn(content.message, content.parseMode),
  );
  if (!content.actions?.length) {
    return { text };
  }
  return {
    text,
    blocks: [
      ...splitIntoSections(text).map((chunk) => ({
        type: 'section',
        text: { type: 'mrkdwn', text: chunk },
      })),
      ...buildActionBlocks(content.actions),
    ],
  };
}
