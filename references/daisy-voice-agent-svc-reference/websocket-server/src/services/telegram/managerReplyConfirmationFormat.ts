import { ChatAction } from '../notification/types';

/** Delimiter lines — reply text lives between these in the confirmation message. */
export const MANAGER_CONFIRM_MSG_DELIM = '────────MESSAGE────────';

/** Inline confirmation callbacks (fixed strings; guest/reply live in message body). */
export const MGR_CALLBACK = {
  AI_SEND: 'mgr_send',
  TAKE_CONTROL: 'mgr_barge',
  DIRECT_SEND: 'mgr_direct_send',
  DIRECT_RELEASE: 'mgr_direct_handback',
} as const;

export type ManagerReplyConfirmAction =
  (typeof MGR_CALLBACK)[keyof typeof MGR_CALLBACK];

/** Guest on AI routing — send via Daisy or take DIRECT control. */
export function managerReplyKeyboardAiMode(): ChatAction[][] {
  return [
    [{ text: '💬 Send via Danny', data: MGR_CALLBACK.AI_SEND }],
    [{ text: '🎛️ Send & Take Control', data: MGR_CALLBACK.TAKE_CONTROL }],
  ];
}

/** Guest already in DIRECT — send only, or send and hand back to Daisy AI. */
export function managerReplyKeyboardDirectMode(): ChatAction[][] {
  return [
    [{ text: '📤 Send', data: MGR_CALLBACK.DIRECT_SEND }],
    [
      {
        text: '💬 Send & switch to Danny',
        data: MGR_CALLBACK.DIRECT_RELEASE,
      },
    ],
  ];
}

export function isManagerReplyConfirmCallback(
  data: string,
): data is ManagerReplyConfirmAction {
  return (
    data === MGR_CALLBACK.AI_SEND ||
    data === MGR_CALLBACK.TAKE_CONTROL ||
    data === MGR_CALLBACK.DIRECT_SEND ||
    data === MGR_CALLBACK.DIRECT_RELEASE
  );
}

/**
 * Buttons on the confirmation card of an email escalation. Unlike the
 * transcript card they name the escalation (`<action>:<escalationId>`, 47
 * bytes at most, under Telegram's 64) because the card's guest is an email
 * conversation id and the click must also be able to resolve the escalation.
 */
export const ESCALATION_CARD_CALLBACK = {
  SEND: 'esc_send',
  RESOLVE_SILENTLY: 'esc_silent',
} as const;

export type EscalationCardAction =
  (typeof ESCALATION_CARD_CALLBACK)[keyof typeof ESCALATION_CARD_CALLBACK];

export function escalationCardKeyboard(escalationId: string): ChatAction[][] {
  return [
    [
      {
        text: '📤 Send',
        data: `${ESCALATION_CARD_CALLBACK.SEND}:${escalationId}`,
      },
    ],
    [
      {
        text: '🔕 Resolve Silently',
        data: `${ESCALATION_CARD_CALLBACK.RESOLVE_SILENTLY}:${escalationId}`,
      },
    ],
  ];
}

export function parseEscalationCardCallback(
  data: string,
): { action: EscalationCardAction; escalationId: string } | null {
  const separator = data.indexOf(':');
  if (separator <= 0) {
    return null;
  }
  const action = data.slice(0, separator);
  const escalationId = data.slice(separator + 1);
  const known = Object.values(ESCALATION_CARD_CALLBACK).find(
    (value) => value === action,
  );
  return known && escalationId ? { action: known, escalationId } : null;
}

/**
 * A header value (the guest, the subject) on one line, without the delimiter.
 * The subject is written by the guest, so it must not be able to open or close
 * the reply the parser reads between the delimiters.
 */
function headerValue(value: string): string {
  return value
    .split(MANAGER_CONFIRM_MSG_DELIM)
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

/** `subject` is shown under the guest for an email reply; the parser below ignores it. */
export function formatManagerReplyConfirmation(
  guestPhone: string,
  replyText: string,
  subject?: string,
): string {
  const safeSubject = subject ? headerValue(subject) : '';
  return (
    'Confirm your message:\n\n' +
    `Guest: ${headerValue(guestPhone) || '(unknown)'}\n` +
    (safeSubject ? `Subject: ${safeSubject}\n` : '') +
    `${MANAGER_CONFIRM_MSG_DELIM}\n` +
    `${replyText}\n` +
    `${MANAGER_CONFIRM_MSG_DELIM}`
  );
}

export function parseManagerReplyConfirmation(
  text: string,
): { guestPhone: string; replyText: string } | null {
  const guestMatch = text.match(/^Guest:\s*(.+)$/m);
  if (!guestMatch) {
    return null;
  }
  const guestPhone = guestMatch[1].trim();

  // The reply runs from the first delimiter to the last one, so a delimiter
  // inside the reply itself (a guest's name in the greeting, say) does not cut it short.
  const first = text.indexOf(MANAGER_CONFIRM_MSG_DELIM);
  const second = text.lastIndexOf(MANAGER_CONFIRM_MSG_DELIM);
  if (first !== -1 && second > first) {
    const replyText = text
      .slice(first + MANAGER_CONFIRM_MSG_DELIM.length, second)
      .trim();
    if (replyText) {
      return { guestPhone, replyText };
    }
  }

  // Legacy quoted format (older confirmations)
  const legacyMatch = text.match(
    /Confirm your message:\s*\n\n"([\s\S]*)"\n\nGuest:\s*(.+)/,
  );
  if (legacyMatch) {
    return {
      guestPhone: legacyMatch[2].trim(),
      replyText: legacyMatch[1].trim(),
    };
  }

  return null;
}
