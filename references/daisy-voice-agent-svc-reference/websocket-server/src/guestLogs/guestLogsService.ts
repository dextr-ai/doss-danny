import dayjs from 'dayjs';
import timezone from 'dayjs/plugin/timezone';
import utc from 'dayjs/plugin/utc';
import { Request } from 'express';
import { ConversationMessageRole } from '../dtos/enum/ConversationMessageRole';
import { ReservationStatus } from '../dtos/enum/ReservationStatus';
import { SessionType } from '../dtos/enum/SessionType';
import {
  GuestLogCallRow,
  GuestLogConversationRow,
  GuestLogDayBucket,
  GuestLogMessageCounts,
  GuestLogMessageRow,
  GuestLogReservationRow,
  GuestLogsRepository,
  MANAGER_REPLY_REGEX,
  TEXT_CONVERSATION_SESSION_TYPES,
} from '../repositories/GuestLogsRepository';
import { isPrivateVapiRecordingUrl } from '../services/vapi/recordingUpload';
import { generatePresignedUrl } from '../utils/aws';
import { KpiStat, logKpi } from '../utils/kpiLogger';
import logger from '../utils/logger';
import {
  GUEST_LOGS_RECORDING_URL_TTL_SECONDS,
  GuestLogCall,
  GuestLogCallDetail,
  GuestLogConversation,
  GuestLogConversationChannel,
  GuestLogConversationDetail,
  GuestLogDailyVolumes,
  GuestLogListResponse,
  GuestLogReservationRef,
  GuestLogsHotel,
  GuestLogStaffMessage,
  GuestLogTranscriptLine,
} from './contracts';
import {
  GuestLogDateRange,
  GuestLogPage,
  GuestLogsRequestError,
  isUuid,
  parseConversationChannel,
  parseDateRange,
  parsePage,
} from './queryValidation';

dayjs.extend(utc);
dayjs.extend(timezone);

type GuestLogQuery = Request['query'];

/** Day buckets for a hotel without a timezone (matches the dashboard default). */
export const DEFAULT_HOTEL_TIMEZONE = 'America/New_York';

/** Bookings that went through (paid/confirmed); NO_SHOW was confirmed before the stay. */
const CONFIRMED_BOOKING_STATUSES: readonly string[] = [
  ReservationStatus.ACTIVE,
  ReservationStatus.NO_SHOW,
];

const CHANNEL_BY_SESSION_TYPE: Partial<
  Record<string, GuestLogConversationChannel>
> = {
  [SessionType.SMS]: 'sms',
  [SessionType.CHAT]: 'chat',
  [SessionType.EMAIL]: 'email',
};

const SESSION_TYPE_BY_CHANNEL: Record<
  GuestLogConversationChannel,
  SessionType
> = {
  sms: SessionType.SMS,
  chat: SessionType.CHAT,
  email: SessionType.EMAIL,
};

/**
 * Runs DB queries one after another. Live calls share Daisy's small pool (10 per task), so a
 * guest logs request holds at most one connection at a time.
 */
async function inSequence<T extends unknown[]>(
  ...tasks: { [K in keyof T]: () => Promise<T[K]> }
): Promise<T> {
  const results: unknown[] = [];
  for (const task of tasks as (() => Promise<unknown>)[]) {
    results.push(await task());
  }
  return results as T;
}

function toIso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** DATE columns arrive as local-midnight Dates from node-pg. */
function toDay(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value.slice(0, 10);
  return dayjs(value).format('YYYY-MM-DD');
}

function splitIntents(intent: string | null): string[] {
  if (!intent) return [];
  return intent
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '');
}

function durationSeconds(
  startedAt: Date | string | null,
  endedAt: Date | string | null,
): number | null {
  const start = toIso(startedAt);
  const end = toIso(endedAt);
  if (!start || !end) return null;
  return Math.max(Math.round((Date.parse(end) - Date.parse(start)) / 1000), 0);
}

/** USER -> guest, AI -> agent, AI rows starting with a manager-reply prefix -> staff (text after the first colon); empty rows dropped. */
export function toTranscriptLine(
  row: GuestLogMessageRow,
): GuestLogTranscriptLine | null {
  const text = row.message?.trim();
  if (!text) return null;
  const at = toIso(row.timestamp);
  if (row.role === ConversationMessageRole.USER) {
    return { role: 'guest', text, at };
  }
  if (row.role !== ConversationMessageRole.AI) return null;
  if (MANAGER_REPLY_REGEX.test(text)) {
    const staffText = text.slice(text.indexOf(':') + 1).trim();
    return staffText ? { role: 'staff', text: staffText, at } : null;
  }
  return { role: 'agent', text, at };
}

function isValidTimezone(name: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

/**
 * The hotel's timezone, or the default when it has none. A value that isn't a timezone is an
 * error (a 500), not the default: the days would be cut in the wrong place without a sign of it.
 */
function hotelTimezone(hotel: GuestLogsHotel): string {
  if (!hotel.timezone) return DEFAULT_HOTEL_TIMEZONE;
  if (!isValidTimezone(hotel.timezone)) {
    throw new Error(
      `Hotel ${hotel.hotel_id} has an invalid timezone: ${JSON.stringify(hotel.timezone)}`,
    );
  }
  return hotel.timezone;
}

function nextDay(day: string): string {
  return dayjs.utc(day).add(1, 'day').format('YYYY-MM-DD');
}

/** Every hotel-local day the range touches, as UTC windows; a date given as from/to is used as is. */
export function buildDayBuckets(
  hotel: GuestLogsHotel,
  range: GuestLogDateRange,
): GuestLogDayBucket[] {
  const tz = hotelTimezone(hotel);
  const firstDay =
    range.fromDay ?? dayjs(range.from).tz(tz).format('YYYY-MM-DD');
  const lastDay =
    range.toDay ??
    dayjs(range.to.getTime() - 1)
      .tz(tz)
      .format('YYYY-MM-DD');
  const first = dayjs.utc(firstDay);
  // Counted rather than compared as text, where '10000-01-01' sorts before '9999-12-31'.
  const dayCount = dayjs.utc(lastDay).diff(first, 'day') + 1;
  const buckets: GuestLogDayBucket[] = [];
  for (let i = 0; i < dayCount; i++) {
    const day = first.add(i, 'day').format('YYYY-MM-DD');
    buckets.push({
      hotel_id: hotel.hotel_id,
      day,
      start: dayjs.tz(day, tz).toDate(),
      end: dayjs.tz(nextDay(day), tz).toDate(),
    });
  }
  return buckets;
}

/**
 * A stored recording the call detail can link to: ours on S3, or a public link. When the upload
 * to S3 fails, the end-of-call webhook stores Vapi's own link instead, and one to Vapi's private
 * storage only opens with Vapi's key: the call has no recording until the backfill copies it to S3.
 */
function isPlayableRecording(stored: string | null): stored is string {
  if (!stored) return false;
  if (stored.startsWith('s3://')) return true;
  return stored.startsWith('http') && !isPrivateVapiRecordingUrl(stored);
}

function parentBookingId(bookingId: string): string {
  return bookingId.split('_')[0];
}

function notFound(what: string): GuestLogsRequestError {
  return new GuestLogsRequestError(404, 'not_found', `${what} not found`);
}

/**
 * Guest conversation logs for one hotel: the hotel of the caller's core JWT. Every query is bound to
 * hotel.hotel_id; a call or conversation of another hotel is a 404.
 */
export class GuestLogsService {
  constructor(
    private readonly repository: GuestLogsRepository = new GuestLogsRepository(),
  ) {}

  /** The token's hotel, or null when Daisy has no live hotel with that id. */
  async findHotel(hotelId: string): Promise<GuestLogsHotel | null> {
    if (!isUuid(hotelId)) return null;
    return this.repository.findHotel(hotelId);
  }

  async listCalls(
    hotel: GuestLogsHotel,
    query: GuestLogQuery,
  ): Promise<GuestLogListResponse<GuestLogCall>> {
    const hotelIds = [hotel.hotel_id];
    const range = parseDateRange(query);
    const page = parsePage(query);
    const [total, rows] = await inSequence(
      () => this.repository.countCalls(hotelIds, range.from, range.to),
      () =>
        this.repository.listCalls(
          hotelIds,
          range.from,
          range.to,
          page.offset,
          page.limit,
        ),
    );
    const data = await this.toCalls(hotelIds, rows);
    return { data, pagination: this.pagination(page, total, data.length) };
  }

  async getCall(
    hotel: GuestLogsHotel,
    id: string,
  ): Promise<GuestLogCallDetail> {
    if (!isUuid(id)) throw notFound('Call');
    const hotelIds = [hotel.hotel_id];
    const row = await this.repository.findCall(hotelIds, id);
    if (!row) throw notFound('Call');

    const [[call], transcriptRows, escalations] = await inSequence(
      () => this.toCalls(hotelIds, [row]),
      () => this.repository.findTranscript(id),
      () => this.repository.findEscalationsBySession(hotelIds, id),
    );
    const recording = await this.presignRecording(
      row.recording_url,
      hotel.hotel_id,
      id,
    );
    return {
      ...call,
      transcript: this.toTranscript(transcriptRows),
      recording_url: recording.url,
      recording_url_expires_at: recording.expiresAt,
      staff_message_details: escalations.map(
        (e): GuestLogStaffMessage => ({
          id: e.id,
          created_at: toIso(e.created_at) ?? '',
          guest_name: e.full_name ?? null,
          phone_number: e.phone_number ?? null,
          message: e.message,
          status: e.status ?? '',
        }),
      ),
    };
  }

  async listConversations(
    hotel: GuestLogsHotel,
    query: GuestLogQuery,
  ): Promise<GuestLogListResponse<GuestLogConversation>> {
    const hotelIds = [hotel.hotel_id];
    const channel = parseConversationChannel(query);
    const range = parseDateRange(query);
    const page = parsePage(query);
    const sessionTypes = channel
      ? [SESSION_TYPE_BY_CHANNEL[channel]]
      : TEXT_CONVERSATION_SESSION_TYPES;
    const [total, rows] = await inSequence(
      () =>
        this.repository.countConversations(
          hotelIds,
          sessionTypes,
          range.from,
          range.to,
        ),
      () =>
        this.repository.listConversations(
          hotelIds,
          sessionTypes,
          range.from,
          range.to,
          page.offset,
          page.limit,
        ),
    );
    const data = await this.toConversations(hotelIds, rows);
    return { data, pagination: this.pagination(page, total, data.length) };
  }

  async getConversation(
    hotel: GuestLogsHotel,
    id: string,
  ): Promise<GuestLogConversationDetail> {
    if (!isUuid(id)) throw notFound('Conversation');
    const hotelIds = [hotel.hotel_id];
    const row = await this.repository.findConversation(
      hotelIds,
      TEXT_CONVERSATION_SESSION_TYPES,
      id,
    );
    if (!row) throw notFound('Conversation');
    const [[conversation], messageRows] = await inSequence(
      () => this.toConversations(hotelIds, [row]),
      () => this.repository.findTranscript(id),
    );
    return { ...conversation, messages: this.toTranscript(messageRows) };
  }

  /** One row per hotel-local day of the range, zero days included. */
  async getDailyVolumes(
    hotel: GuestLogsHotel,
    query: GuestLogQuery,
  ): Promise<GuestLogDailyVolumes[]> {
    const range = parseDateRange(query);
    const buckets = buildDayBuckets(hotel, range);
    if (buckets.length === 0) return [];

    const [calls, conversations, texts, escalations, reservations] =
      await inSequence(
        () => this.repository.getDailyCalls(buckets),
        () => this.repository.getDailyConversations(buckets),
        () => this.repository.getDailyTextMessages(buckets),
        () => this.repository.getDailyEscalations(buckets),
        () => this.repository.getDailyAgentReservations(buckets),
      );

    const rows = new Map<string, GuestLogDailyVolumes>();
    for (const bucket of buckets) {
      rows.set(bucket.day, {
        hotel_id: bucket.hotel_id,
        date: bucket.day,
        calls: 0,
        call_minutes: 0,
        calls_transferred: 0,
        staff_messages: 0,
        booking_links_sent: 0,
        bookings_paid: 0,
        sms_conversations: 0,
        chat_conversations: 0,
        email_conversations: 0,
        guest_text_messages: 0,
        agent_text_messages: 0,
      });
    }

    for (const call of calls) {
      const row = rows.get(call.day);
      if (!row) continue;
      row.calls = call.calls;
      row.call_minutes = Math.round((call.call_seconds / 60) * 10) / 10;
      row.calls_transferred = call.calls_transferred;
    }
    for (const entry of conversations) {
      const row = rows.get(entry.day);
      const channel = CHANNEL_BY_SESSION_TYPE[entry.session_type];
      if (!row || !channel) continue;
      row[`${channel}_conversations` as const] += entry.conversations;
    }
    for (const entry of texts) {
      const row = rows.get(entry.day);
      if (!row) continue;
      row.guest_text_messages = entry.guest_messages;
      row.agent_text_messages = entry.agent_messages;
    }
    for (const entry of escalations) {
      const row = rows.get(entry.day);
      if (row) row.staff_messages = entry.count;
    }

    const bookingsByDay = new Map<string, Map<string, boolean>>();
    for (const reservation of reservations) {
      const byBooking =
        bookingsByDay.get(reservation.day) ?? new Map<string, boolean>();
      const parent = parentBookingId(reservation.booking_id);
      byBooking.set(
        parent,
        (byBooking.get(parent) ?? false) ||
          CONFIRMED_BOOKING_STATUSES.includes(reservation.status),
      );
      bookingsByDay.set(reservation.day, byBooking);
    }
    for (const [day, byBooking] of bookingsByDay) {
      const row = rows.get(day);
      if (!row) continue;
      row.booking_links_sent = byBooking.size;
      row.bookings_paid = [...byBooking.values()].filter(Boolean).length;
    }

    return [...rows.values()];
  }

  private pagination(page: GuestLogPage, total: number, returned: number) {
    return {
      page: page.page,
      limit: page.limit,
      total,
      has_more: page.offset + returned < total,
    };
  }

  private toTranscript(rows: GuestLogMessageRow[]): GuestLogTranscriptLine[] {
    return rows
      .map(toTranscriptLine)
      .filter((line): line is GuestLogTranscriptLine => line !== null);
  }

  /** Escalations and reservations count only when their own hotel is the token's, as in getCall. */
  private async toCalls(
    hotelIds: string[],
    rows: GuestLogCallRow[],
  ): Promise<GuestLogCall[]> {
    const sessionIds = rows.map((row) => row.id);
    const [escalationCounts, reservations] = await inSequence(
      () => this.repository.countEscalationsBySession(hotelIds, sessionIds),
      () => this.repository.findReservationsBySessions(hotelIds, sessionIds),
    );
    const reservationsBySession = new Map<string, GuestLogReservationRef[]>();
    for (const reservation of reservations) {
      const list = reservationsBySession.get(reservation.session_id) ?? [];
      list.push(this.toReservationRef(reservation));
      reservationsBySession.set(reservation.session_id, list);
    }
    return rows.map((row) => ({
      id: row.id,
      hotel_id: row.hotel_id,
      started_at: toIso(row.started_at),
      ended_at: toIso(row.ended_at),
      duration_seconds: durationSeconds(row.started_at, row.ended_at),
      caller_phone_number: row.caller_phone_number ?? null,
      hotel_phone_number: row.assistant_phone_number ?? null,
      summary: row.summary ?? null,
      intents: splitIntents(row.intent),
      transferred_to_staff: row.call_forwarded === 'true',
      staff_messages: escalationCounts.get(row.id) ?? 0,
      reservations: reservationsBySession.get(row.id) ?? [],
      has_recording: isPlayableRecording(row.recording_url),
    }));
  }

  private toReservationRef(
    row: GuestLogReservationRow,
  ): GuestLogReservationRef {
    return {
      booking_id: row.booking_id ?? null,
      status: row.status,
      payment_status: row.payment_status ?? null,
      check_in: toDay(row.check_in),
      check_out: toDay(row.check_out),
      created_at: toIso(row.created_at) ?? '',
    };
  }

  private async toConversations(
    hotelIds: string[],
    rows: GuestLogConversationRow[],
  ): Promise<GuestLogConversation[]> {
    const sessionIds = rows.map((row) => row.id);
    const [counts, handoffs] = await inSequence(
      () => this.repository.countMessagesBySession(sessionIds),
      () => this.repository.countEscalationsBySession(hotelIds, sessionIds),
    );
    const countsBySession = new Map<string, GuestLogMessageCounts>(
      counts.map((c) => [c.session_id, c]),
    );
    return rows.flatMap((row) => {
      const channel = CHANNEL_BY_SESSION_TYPE[row.session_type];
      if (!channel) return [];
      const messageCounts = countsBySession.get(row.id);
      return [
        {
          id: row.id,
          hotel_id: row.hotel_id,
          channel,
          guest_identifier: row.caller_phone_number ?? null,
          started_at: toIso(row.created_at) ?? '',
          last_message_at:
            toIso(messageCounts?.last_message_at) ??
            toIso(row.last_messaged_at),
          guest_messages: messageCounts?.guest_messages ?? 0,
          agent_messages: messageCounts?.agent_messages ?? 0,
          staff_messages: messageCounts?.staff_messages ?? 0,
          staff_handoffs: handoffs.get(row.id) ?? 0,
        },
      ];
    });
  }

  /**
   * A link that can't be signed must not cost the client the whole call (summary, transcript,
   * messages): the call comes back with has_recording true and recording_url null, which the
   * API documents as "the link is unavailable right now", and the failure is logged and counted.
   */
  private async presignRecording(
    stored: string | null,
    hotelId: string,
    callId: string,
  ): Promise<{ url: string | null; expiresAt: string | null }> {
    if (!isPlayableRecording(stored)) return { url: null, expiresAt: null };
    if (!stored.startsWith('s3://')) return { url: stored, expiresAt: null };
    const expiresAt = new Date(
      Date.now() + GUEST_LOGS_RECORDING_URL_TTL_SECONDS * 1000,
    ).toISOString();
    try {
      const url = await generatePresignedUrl(
        stored,
        GUEST_LOGS_RECORDING_URL_TTL_SECONDS,
      );
      return { url, expiresAt };
    } catch (error) {
      logger.error('Guest logs: could not sign the recording link', {
        hotel_id: hotelId,
        call_id: callId,
        reason: error instanceof Error ? error.message : 'unknown',
      });
      logKpi({
        stat: KpiStat.GuestLogsRecordingLinkFailed,
        value: 1,
        contextName: 'guestLogs.callDetail',
        clientId: hotelId,
      });
      return { url: null, expiresAt: null };
    }
  }
}

export const guestLogsService = new GuestLogsService();
