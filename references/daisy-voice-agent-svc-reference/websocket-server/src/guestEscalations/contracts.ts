/**
 * Contracts for the escalation routes (/api/guest-escalations), called by the api-gateway with the
 * core JWT it redeemed from a client's API key. An escalation is a message or request Danny (calls)
 * or Grace (SMS, web chat, email) passed to the hotel's team; it is also posted as an alert in the
 * hotel's chat (Slack, Teams or Telegram). The hotel is always the token's (req.user.hotel_id).
 * Listing and reading need any key; setting a status needs `conversations:send`.
 */

export { CONVERSATIONS_SEND_PERMISSION } from '../guestMessages/contracts';

export const ESCALATIONS_DEFAULT_RANGE_DAYS = 30;

/** What the API calls an escalation's state (Daisy stores OPEN, IN_PROGRESS, DONE). */
export type EscalationApiStatus = 'pending' | 'in_progress' | 'resolved';

/** The statuses a client may set: the in-progress and done marks of the chat alert. */
export type EscalationSettableStatus =
  | 'in_progress'
  | 'resolved'
  | 'resolved_silently';

export type EscalationSource = 'call' | 'sms' | 'web_chat' | 'email';

export interface GuestEscalation {
  id: string;
  source: EscalationSource | null;
  status: EscalationApiStatus;
  reason: string;
  guest_name: string | null;
  /** Null for an email escalation (the guest has no phone number on it). */
  guest_phone_number: string | null;
  /** The session (conversation or call) the escalation was raised in. */
  conversation_id: string | null;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
}

export interface GuestEscalationChange {
  dry_run: boolean;
  id: string;
  previous_status: EscalationApiStatus;
  status: EscalationApiStatus;
  changed: boolean;
  /** Whether this call updated the alert in the hotel's chat; false (no error) when nothing changed. */
  chat_updated: boolean;
  chat_update_error?: string;
}

export type EscalationErrorCode =
  | 'forbidden' // 403: no hotel in the token, or the key can't update escalations
  | 'not_found' // 404: unknown escalation, or another hotel's
  | 'invalid_request' // 400: bad query or body
  | 'already_resolved' // 409: a resolved escalation can't go back to in progress
  | 'method_not_allowed' // 405
  | 'internal_error'; // 500

export class GuestEscalationError extends Error {
  constructor(
    readonly status: number,
    readonly code: EscalationErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'GuestEscalationError';
  }
}
