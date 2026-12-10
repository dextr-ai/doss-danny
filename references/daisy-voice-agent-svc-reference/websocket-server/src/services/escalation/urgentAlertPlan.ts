import {
  URGENT_ALERT_DEFAULT_MANAGER_ATTEMPTS,
  URGENT_ALERT_DEFAULT_MAX_MINUTES,
  URGENT_ALERT_DEFAULT_RETRY_MINUTES,
  UrgentAlertConfiguration,
  UrgentAlertContact,
} from '../../types/hotelConfiguration';

export interface UrgentAlertSettings {
  managerAttempts: number;
  retryMinutes: number;
  maxMinutes: number;
  otherAreaHotelId: string | null;
  backups: UrgentAlertContact[];
}

/** `urgent_alert` with its defaults filled in. */
export function urgentAlertSettings(
  config: UrgentAlertConfiguration,
): UrgentAlertSettings {
  return {
    managerAttempts:
      config.manager_attempts ?? URGENT_ALERT_DEFAULT_MANAGER_ATTEMPTS,
    retryMinutes: config.retry_minutes ?? URGENT_ALERT_DEFAULT_RETRY_MINUTES,
    maxMinutes: config.max_minutes ?? URGENT_ALERT_DEFAULT_MAX_MINUTES,
    otherAreaHotelId: config.other_area_hotel_id || null,
    backups: config.backup_contacts ?? [],
  };
}

/** One alert call. `text`: the person also gets the alert by text, just before it. */
export type UrgentAlertStep =
  | { target: 'manager' | 'other_area'; text: boolean }
  | { target: 'backup'; contact: UrgentAlertContact; text: boolean };

/**
 * The calls of one round, in order. The first round calls the manager on duty
 * up to `managerAttempts` times, counting the agent's unanswered live
 * transfer, then the other area's manager (when the hotel names that area) up
 * to `managerAttempts` times; every later round calls each of them once. Each
 * backup is called once a round. A person's first call of a round comes with
 * a text.
 */
export function roundSteps(
  round: number,
  settings: UrgentAlertSettings,
  transferAttempted: boolean,
): UrgentAlertStep[] {
  const managerCalls =
    round === 1
      ? Math.max(settings.managerAttempts - (transferAttempted ? 1 : 0), 0)
      : 1;
  const otherAreaCalls = !settings.otherAreaHotelId
    ? 0
    : round === 1
      ? settings.managerAttempts
      : 1;
  const calls = (
    target: 'manager' | 'other_area',
    count: number,
  ): UrgentAlertStep[] =>
    Array.from({ length: count }, (_, index) => ({
      target,
      text: index === 0,
    }));
  return [
    ...calls('manager', managerCalls),
    ...calls('other_area', otherAreaCalls),
    ...settings.backups.map((contact) => ({
      target: 'backup' as const,
      contact,
      text: true,
    })),
  ];
}

function digitsOf(phone: string): string {
  return phone.replace(/\D/g, '');
}

/**
 * The 10 national digits of a North American number (+1, or 10 or 11 digits
 * stored without a "+"), else null.
 */
function northAmerican(phone: string): string | null {
  const digits = digitsOf(phone);
  if (phone.trim().startsWith('+') && !phone.trim().startsWith('+1')) {
    return null;
  }
  if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
  return digits.length === 10 ? digits : null;
}

/** A North American number as "(828) 301-5780"; any other number as given. */
export function displayNumber(phone: string): string {
  const national = northAmerican(phone);
  return national
    ? `(${national.slice(0, 3)}) ${national.slice(3, 6)}-${national.slice(6)}`
    : phone;
}

/** A number read out digit by digit, in groups: "8 2 8, 3 0 1, 5 7 8 0". */
export function spokenNumber(phone: string): string {
  const national = northAmerican(phone);
  const groups = national
    ? [national.slice(0, 3), national.slice(3, 6), national.slice(6)]
    : [digitsOf(phone)];
  return groups.map((group) => group.split('').join(' ')).join(', ');
}

export function last4(phone: string | null | undefined): string {
  return digitsOf(phone ?? '').slice(-4);
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** The report is cut to about this many characters, so the call and the text stay short. */
export const URGENT_ALERT_SUMMARY_MAX = 300;

export interface UrgentAlertDetails {
  hotelName: string;
  summary: string;
  guestName?: string | null;
  room?: string | null;
  callbackNumber?: string | null;
}

export function urgentAlertSummary(raw: string): string {
  const text = raw.replace(/\s+/g, ' ').trim();
  return text.length > URGENT_ALERT_SUMMARY_MAX
    ? `${text.slice(0, URGENT_ALERT_SUMMARY_MAX).trimEnd()}…`
    : text;
}

function guestLine(details: UrgentAlertDetails): string {
  const parts = [
    details.guestName ? `Guest: ${details.guestName}` : null,
    details.room ? `room ${details.room}` : null,
  ].filter(Boolean);
  return parts.length ? `${parts.join(', ')}.` : '';
}

const VOICE = 'Polly.Matthew-Neural';

function say(text: string): string {
  return `<Say voice="${VOICE}">${escapeXml(text)}</Say>`;
}

/**
 * The alert call: the report, the guest and their callback number, said
 * twice, and "press 1" to confirm. Pressing 1 posts to `ackUrl`; a
 * voicemail records the whole message. Without `ackUrl` the call only reads
 * the alert.
 */
export function urgentAlertCallTwiml(
  details: UrgentAlertDetails,
  ackUrl: string | null,
  managerMissed: boolean,
): string {
  const callback = details.callbackNumber
    ? ` Call them back at ${spokenNumber(details.callbackNumber)}.`
    : '';
  const ask = ackUrl ? ' Press 1 if you will take care of it.' : '';
  const intro = managerMissed
    ? `I'm calling on behalf of ${details.hotelName}. The manager on duty didn't answer.`
    : `This is an urgent call from the AI assistant at ${details.hotelName}.`;
  const first = `${intro} ${details.summary} ${guestLine(details)}${callback}${ask}`;
  const again = `Again: ${details.summary}${callback}${ask}`;
  const body = `${say(first)}<Pause length="1"/>${say(again)}`;
  const closing = say(
    "Nobody has confirmed yet, so we'll keep calling. The details are in the hotel's alerts channel. Goodbye.",
  );
  if (!ackUrl) return `<Response>${body}${closing}</Response>`;
  return `<Response><Gather input="dtmf" numDigits="1" timeout="6" action="${escapeXml(ackUrl)}" method="POST">${body}</Gather>${closing}</Response>`;
}

/** What the person hears after pressing 1. */
export function urgentAlertConfirmedTwiml(details: UrgentAlertDetails): string {
  const callback = details.callbackNumber
    ? ` The guest's callback number is ${spokenNumber(details.callbackNumber)}. Again, ${spokenNumber(details.callbackNumber)}.`
    : '';
  return `<Response>${say(`Thank you, you're confirmed, and we'll stop calling.${callback} Goodbye.`)}</Response>`;
}

/** What a person hears after pressing 1 on an alert that had already ended unconfirmed. */
export function urgentAlertEndedTwiml(): string {
  return `<Response>${say("This alert has already ended. Please check the hotel's alerts channel. Goodbye.")}</Response>`;
}

/** What a key other than 1 hears: the question again. */
export function urgentAlertRetryTwiml(ackUrl: string): string {
  return `<Response><Gather input="dtmf" numDigits="1" timeout="6" action="${escapeXml(ackUrl)}" method="POST">${say('To confirm you will take care of it, press 1.')}</Gather>${say('Goodbye.')}</Response>`;
}

/** The text that comes with a person's first alert call of a round. */
export function urgentAlertSmsText(
  details: UrgentAlertDetails,
  round: number,
  canPressOne: boolean,
  managerMissed: boolean,
): string {
  const head = round === 1 ? 'URGENT' : 'STILL NOT CONFIRMED';
  const missed = managerMissed ? " The manager on duty didn't answer." : '';
  const callback = details.callbackNumber
    ? ` Call them back: ${displayNumber(details.callbackNumber)}.`
    : '';
  const stop = canPressOne
    ? 'To stop these alerts, press 1 on our call, or mark it in progress or done in the alerts channel.'
    : 'To stop these alerts, mark it in progress or done in the alerts channel.';
  const guest = guestLine(details);
  return `${head}, ${details.hotelName}:${missed} ${details.summary}${guest ? ` ${guest}` : ''}${callback} ${stop}`;
}
