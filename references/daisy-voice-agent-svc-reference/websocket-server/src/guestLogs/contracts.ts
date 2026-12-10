/**
 * Contracts for the read-only guest conversation logs endpoints (GET /api/guest-logs/...).
 *
 * The api-gateway (api.dextr.ai) redeems a client's API key at core for a core JWT scoped to
 * one business entity and calls these routes with it. authMiddleware takes the Daisy hotel from
 * the token's businessEnts (req.user.hotel_id); every query is bound to that hotel only. Nothing
 * here is PMS-specific: calls and text/chat/email conversations look the same for every hotel.
 */

/** The hotel a request reads: the token's hotel, as stored in Daisy. */
export interface GuestLogsHotel {
  hotel_id: string;
  hotel_name: string;
  timezone: string | null;
}

// ---------- Limits ----------

export const GUEST_LOGS_DEFAULT_RANGE_DAYS = 7;
export const GUEST_LOGS_MAX_RANGE_DAYS = 31;
export const GUEST_LOGS_DEFAULT_LIMIT = 50;
export const GUEST_LOGS_MAX_LIMIT = 100;
/** Recording links are presigned S3 URLs that expire after this many seconds. */
export const GUEST_LOGS_RECORDING_URL_TTL_SECONDS = 3600;

// ---------- Common query + response shapes ----------

/** Shared list query: from/to (ISO 8601), page, limit. The hotel always comes from the token. */
export interface GuestLogListQuery {
  from?: string;
  to?: string;
  page?: number;
  limit?: number;
}

export interface GuestLogPagination {
  page: number;
  limit: number;
  total: number;
  has_more: boolean;
}

export interface GuestLogListResponse<T> {
  data: T[];
  pagination: GuestLogPagination;
}

export interface GuestLogItemResponse<T> {
  data: T;
}

/** A missing or invalid token is answered by authMiddleware (401) before these routes run. */
export type GuestLogsErrorCode =
  | 'forbidden' // 403: the token names no Daisy hotel
  | 'not_found' // 404: unknown route, hotel, call or conversation (or one of another hotel)
  | 'invalid_request' // 400: bad query (dates, range > 31 days, limit, channel...)
  | 'method_not_allowed' // 405: anything but GET, HEAD included
  | 'internal_error'; // 500

export interface GuestLogsErrorBody {
  error: { code: GuestLogsErrorCode; message: string };
}

// ---------- Resources ----------

export interface GuestLogReservationRef {
  booking_id: string | null;
  status: string;
  payment_status: string | null;
  check_in: string | null;
  check_out: string | null;
  created_at: string;
}

export interface GuestLogStaffMessage {
  id: string;
  created_at: string;
  guest_name: string | null;
  phone_number: string | null;
  message: string;
  status: string;
}

/** GET /api/guest-logs/calls item. Only ended voice calls (session_type CALL). */
export interface GuestLogCall {
  id: string; // Daisy session id
  hotel_id: string;
  started_at: string | null;
  ended_at: string | null;
  duration_seconds: number | null;
  caller_phone_number: string | null;
  hotel_phone_number: string | null; // the AI line that was called
  summary: string | null;
  intents: string[];
  transferred_to_staff: boolean;
  staff_messages: number; // escalations created on this call
  reservations: GuestLogReservationRef[];
  has_recording: boolean; // the detail has a recording_url (false while the recording is only in Vapi's private storage)
}

export interface GuestLogTranscriptLine {
  role: 'guest' | 'agent' | 'staff' | 'system';
  text: string;
  at: string | null;
}

/** GET /api/guest-logs/calls/:id */
export interface GuestLogCallDetail extends GuestLogCall {
  transcript: GuestLogTranscriptLine[];
  /** Presigned link, valid for GUEST_LOGS_RECORDING_URL_TTL_SECONDS; null when there is no recording. */
  recording_url: string | null;
  recording_url_expires_at: string | null;
  staff_message_details: GuestLogStaffMessage[];
}

export type GuestLogConversationChannel = 'sms' | 'chat' | 'email';

/** GET /api/guest-logs/conversations item (Danny/Grace text, web chat and email sessions). */
export interface GuestLogConversation {
  id: string; // Daisy session id
  hotel_id: string;
  channel: GuestLogConversationChannel;
  /** Phone number for sms, the email thread id for email, an opaque visitor id for chat. */
  guest_identifier: string | null;
  started_at: string;
  last_message_at: string | null;
  guest_messages: number;
  agent_messages: number;
  staff_messages: number;
  staff_handoffs: number; // escalations created in this conversation
}

export interface GuestLogConversationDetail extends GuestLogConversation {
  messages: GuestLogTranscriptLine[];
}

/** GET /api/guest-logs/daily-volumes row: the token's hotel, one local day (hotel timezone). */
export interface GuestLogDailyVolumes {
  hotel_id: string;
  date: string; // YYYY-MM-DD in the hotel's timezone
  calls: number;
  call_minutes: number;
  calls_transferred: number;
  staff_messages: number; // escalations from any channel
  booking_links_sent: number; // reservations created by Danny that day
  bookings_paid: number; // of those, now ACTIVE/confirmed
  sms_conversations: number;
  chat_conversations: number;
  email_conversations: number;
  guest_text_messages: number; // inbound sms/chat/email messages from guests
  agent_text_messages: number; // replies from Danny/Grace
}
