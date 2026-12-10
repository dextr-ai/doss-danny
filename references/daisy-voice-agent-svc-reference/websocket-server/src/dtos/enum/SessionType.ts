export enum SessionType {
  CALL = 'CALL',
  CHAT = 'CHAT',
  SMS = 'SMS',
  WEB = 'WEB',
  /** A guest email thread; the caller id is the thread's opaque conversation id. */
  EMAIL = 'EMAIL',
  EXTERNAL = 'EXTERNAL',
}

/** SessionType values that represent a communication channel via DAISY (i.e. have a real session). */
export enum DAISY_SESSION_TYPES {
  CALL = 'CALL',
  CHAT = 'CHAT',
  SMS = 'SMS',
  WEB = 'WEB',
  EMAIL = 'EMAIL',
}

/**
 * Sessions whose caller id is an opaque key (the web-chat session id, the
 * email thread's conversation id), never a phone number to normalize.
 */
export const OPAQUE_CALLER_ID_SESSION_TYPES: readonly string[] = [
  SessionType.CHAT,
  SessionType.EMAIL,
];

/** Sessions whose caller number is a phone the caller holds: a call's caller ID, an SMS sender. */
export const CALLER_ID_SESSION_TYPES: readonly string[] = [
  SessionType.CALL,
  SessionType.SMS,
];

/**
 * A full caller ID, as validatePhoneNumber stores it (digits only). A hidden
 * caller ID's stand-in (`266696687`) and other short numbers don't match.
 */
export const CALLER_ID_DIGITS = /^\d{10,15}$/;

export function hasOpaqueCallerId(
  sessionType: string | null | undefined,
): boolean {
  return OPAQUE_CALLER_ID_SESSION_TYPES.includes(sessionType ?? '');
}

/** Email conversation ids are matched exactly, so they are stored trimmed. */
export function normalizeOpaqueCallerId<T extends string | null | undefined>(
  sessionType: string | null | undefined,
  callerId: T,
): T {
  return sessionType === SessionType.EMAIL && typeof callerId === 'string'
    ? (callerId.trim() as T)
    : callerId;
}

/** Text channels: a booking made in one gets the secure payment link in the reply. */
export const TEXT_SESSION_TYPES: readonly SessionType[] = [
  SessionType.SMS,
  SessionType.CHAT,
  SessionType.EMAIL,
];
