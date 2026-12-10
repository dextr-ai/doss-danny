/**
 * Contracts for sending a message to a guest in an existing conversation
 * (POST /api/guest-conversations/:id/messages), called by the api-gateway with
 * the core JWT it redeemed from a client's API key. The key's automation user
 * must hold the `conversations:send` permission.
 */

/** The core permission an API key's automation user needs to send (core USER_PERMISSION_CONVERSATIONS_SEND). */
export const CONVERSATIONS_SEND_PERMISSION = 'conversations:send';

/** Same limit as the dashboard's SMS inbox reply (smsInboxSendBodySchema). */
export const GUEST_MESSAGE_MAX_LENGTH = 3200;

export type GuestMessageErrorCode =
  | 'forbidden' // 403: no hotel in the token, or the key can't send
  | 'not_found' // 404: no such conversation for this hotel
  | 'invalid_request' // 400: bad body or dry_run
  | 'conversation_closed' // 409: the conversation has ended
  | 'sms_not_configured' // 409: the hotel has no SMS number
  | 'channel_not_supported' // 422: web chat or email (SMS only for now)
  | 'method_not_allowed' // 405
  | 'internal_error'; // 500

export interface GuestMessageErrorBody {
  error: { code: GuestMessageErrorCode; message: string };
}

/** 201 body: `{ data: SentGuestMessage }`. */
export interface SentGuestMessage {
  conversation_id: string;
  channel: 'sms';
  /** The exact text the guest got, with the "Response from the manager at <hotel>:" prefix. */
  text: string;
  sent_at: string;
}

/** 200 body for `dry_run=true`: `{ data: GuestMessagePreview }`. Nothing is sent. */
export interface GuestMessagePreview {
  dry_run: true;
  conversation_id: string;
  channel: 'sms';
  text: string;
}

/** A refused or failed send, with the HTTP status the controller answers. */
export class GuestMessageError extends Error {
  constructor(
    readonly status: number,
    readonly code: GuestMessageErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'GuestMessageError';
  }
}
