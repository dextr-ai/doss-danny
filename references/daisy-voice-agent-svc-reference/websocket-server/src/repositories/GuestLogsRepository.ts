import { Knex } from 'knex';
import { ConversationMessageRole } from '../dtos/enum/ConversationMessageRole';
import { SessionType } from '../dtos/enum/SessionType';
import { GuestLogsHotel } from '../guestLogs/contracts';
import { BaseRepository } from './BaseRepository';

/**
 * The characters String.prototype.trim() removes, as the inside of a bracket expression that a
 * Postgres regex and a JS one read alike. The patterns below are run by both, so SQL counts
 * exactly the rows toTranscriptLine keeps.
 */
const BLANK =
  ' \\t\\n\\v\\f\\r\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff';

/** Text with something to show once trimmed. */
const VISIBLE_TEXT_PATTERN = `[^${BLANK}]`;

/**
 * Staff replies sent through Daisy are stored as AI rows (there is no staff role) starting
 * `Response from the manager at <hotel>:` (SessionService.coreManagerSmsSend), or
 * `Response from Manager:` / `Response from the manager:` in older rows. Matched without case,
 * with `~*` in SQL; the text after the first colon is the reply.
 */
export const MANAGER_REPLY_PATTERN = `^[${BLANK}]*Response from (the )?manager( at [^:]*)?:`;
export const MANAGER_REPLY_REGEX = new RegExp(MANAGER_REPLY_PATTERN, 'i');

/** A staff reply with no text after its colon, which has no line in the transcript. */
const EMPTY_MANAGER_REPLY_PATTERN = `${MANAGER_REPLY_PATTERN}[${BLANK}]*$`;

const TRANSCRIPT_ROLES = [
  ConversationMessageRole.USER,
  ConversationMessageRole.AI,
];

export const TEXT_CONVERSATION_SESSION_TYPES: readonly SessionType[] = [
  SessionType.SMS,
  SessionType.CHAT,
  SessionType.EMAIL,
];

/** Session types the voice webhook copies call summaries into. */
const SUMMARY_COPY_SESSION_TYPES: readonly SessionType[] = [
  SessionType.SMS,
  SessionType.CHAT,
];

interface RawSql {
  sql: string;
  bindings: Knex.RawBinding[];
}

/**
 * At hotels with sms_agent_enabled, the end-of-call webhook (VapiWebhookService) writes each
 * call's summary into the caller's SMS session as an AI message, for the SMS agent's context;
 * the guest never receives it. This LEFT JOIN finds such a row: an AI message in an SMS or chat
 * session whose text equals the summary of a call from the same number to the same hotel.
 * `summary_copy.summary IS NULL` keeps the other rows. Postgres plans it as an anti-join on
 * idx_sessions_sms_inbox_list and idx_conversations_conversation_session_id (pg-mem, used by
 * the unit tests, can't run the equivalent correlated NOT EXISTS).
 */
function summaryCopyJoin(message: string, session: string): RawSql {
  return {
    sql: `LEFT JOIN (
        SELECT cs.hotel_id, cs.caller_phone_number, cc.summary
        FROM sessions cs
        JOIN conversations cc ON cc.conversation_session_id = cs.id
        WHERE cs.session_type = ? AND cc.summary IS NOT NULL
      ) AS summary_copy
        ON ${message}.role = ?
        AND ${session}.session_type IN (${SUMMARY_COPY_SESSION_TYPES.map(() => '?').join(', ')})
        AND summary_copy.hotel_id = ${session}.hotel_id
        AND summary_copy.caller_phone_number = ${session}.caller_phone_number
        AND summary_copy.summary = ${message}.message`,
    bindings: [
      SessionType.CALL,
      ConversationMessageRole.AI,
      ...SUMMARY_COPY_SESSION_TYPES,
    ],
  };
}

/**
 * A line the transcript shows, as toTranscriptLine decides it: a guest, agent or staff row with
 * text that isn't a copied call summary (needs summaryCopyJoin).
 */
function visibleMessageWhere(message: string): RawSql {
  return {
    sql: `${message}.role IN (?, ?)
      AND ${message}.message IS NOT NULL AND ${message}.message ~* ?
      AND NOT (${message}.role = ? AND ${message}.message ~* ?)
      AND summary_copy.summary IS NULL`,
    bindings: [
      ...TRANSCRIPT_ROLES,
      VISIBLE_TEXT_PATTERN,
      ConversationMessageRole.AI,
      EMPTY_MANAGER_REPLY_PATTERN,
    ],
  };
}

/** Ids of the hotels' sessions of these types that have at least one visible message. */
function sessionsWithVisibleMessages(
  hotelIds: string[],
  sessionTypes: readonly SessionType[],
): RawSql {
  const join = summaryCopyJoin('vm', 'vs');
  const where = visibleMessageWhere('vm');
  return {
    sql: `SELECT vs.id
      FROM sessions vs
      JOIN conversations vc ON vc.conversation_session_id = vs.id
      JOIN conversation_messages vm ON vm.conversation_id = vc.id
      ${join.sql}
      WHERE vs.hotel_id IN (${hotelIds.map(() => '?').join(', ')})
        AND vs.session_type IN (${sessionTypes.map(() => '?').join(', ')})
        AND ${where.sql}`,
    bindings: [
      ...join.bindings,
      ...hotelIds,
      ...sessionTypes,
      ...where.bindings,
    ],
  };
}

/**
 * A call session can hold more than one ended conversation: createConversationMessages starts a
 * new one when the latest has ended. This LEFT JOIN finds a later ended conversation of the same
 * session; `WHERE <later>.id IS NULL` keeps only the session's latest ended conversation by started_at
 * (then id), the one findCall returns, so each call counts once. An anti-join on
 * idx_conversations_conversation_session_id, written as a join for pg-mem (see summaryCopyJoin).
 */
function laterEndedConversationJoin(
  conversation: string,
  later: string,
): string {
  return `LEFT JOIN conversations ${later}
      ON ${later}.conversation_session_id = ${conversation}.conversation_session_id
      AND ${later}.ended_at IS NOT NULL
      AND (${later}.started_at > ${conversation}.started_at
        OR (${later}.started_at = ${conversation}.started_at AND ${later}.id > ${conversation}.id))`;
}

/** Sessions where the AI agent (voice or text) can create a booking. */
const AGENT_BOOKING_SESSION_TYPES: readonly SessionType[] = [
  SessionType.CALL,
  ...TEXT_CONVERSATION_SESSION_TYPES,
];

/** One hotel-local day as a UTC [start, end) window. */
export interface GuestLogDayBucket {
  hotel_id: string;
  day: string;
  start: Date;
  end: Date;
}

export interface GuestLogCallRow {
  id: string;
  hotel_id: string;
  caller_phone_number: string | null;
  assistant_phone_number: string | null;
  started_at: Date | string | null;
  ended_at: Date | string | null;
  summary: string | null;
  intent: string | null;
  recording_url: string | null;
  call_forwarded: string | null;
}

export interface GuestLogConversationRow {
  id: string;
  hotel_id: string;
  session_type: string;
  caller_phone_number: string | null;
  created_at: Date | string;
  last_messaged_at: Date | string | null;
}

export interface GuestLogMessageRow {
  role: string;
  message: string | null;
  timestamp: Date | string | null;
}

export interface GuestLogMessageCounts {
  session_id: string;
  guest_messages: number;
  agent_messages: number;
  staff_messages: number;
  last_message_at: Date | string | null;
}

export interface GuestLogReservationRow {
  session_id: string;
  booking_id: string | null;
  status: string;
  payment_status: string | null;
  check_in: Date | string | null;
  check_out: Date | string | null;
  created_at: Date | string | null;
}

export interface GuestLogEscalationRow {
  id: string;
  session_id: string;
  created_at: Date | string | null;
  full_name: string | null;
  phone_number: string | null;
  message: string;
  status: string | null;
}

export interface GuestLogDailyCallRow {
  hotel_id: string;
  day: string;
  calls: number;
  call_seconds: number;
  calls_transferred: number;
}

export interface GuestLogDailySessionTypeRow {
  hotel_id: string;
  day: string;
  session_type: string;
  conversations: number;
}

export interface GuestLogDailyTextMessageRow {
  hotel_id: string;
  day: string;
  guest_messages: number;
  agent_messages: number;
}

export interface GuestLogDailyCountRow {
  hotel_id: string;
  day: string;
  count: number;
}

export interface GuestLogDailyReservationRow {
  hotel_id: string;
  day: string;
  booking_id: string;
  status: string;
}

function rowsOf<T>(result: { rows?: T[] } | T[]): T[] {
  return Array.isArray(result) ? result : (result.rows ?? []);
}

/**
 * Read-only queries behind the guest logs endpoints (/api/guest-logs). Every query is scoped
 * to the hotel ids the caller passes (the hotel of the request's core JWT).
 */
export class GuestLogsRepository extends BaseRepository {
  /** A hotel that is not soft-deleted, with the name and timezone the day buckets use. */
  async findHotel(hotelId: string): Promise<GuestLogsHotel | null> {
    const row = await this.db('hotels')
      .where('id', hotelId)
      .whereNull('deleted_at')
      .select('id as hotel_id', 'name as hotel_name', 'timezone')
      .first();
    return row ? { ...row, timezone: row.timezone ?? null } : null;
  }

  /** Ended calls of the hotels, one row per session: its latest ended conversation is `c`. */
  private endedCallsQuery(hotelIds: string[]): Knex.QueryBuilder {
    return this.db('sessions as s')
      .join('conversations as c', 'c.conversation_session_id', 's.id')
      .joinRaw(laterEndedConversationJoin('c', 'later_c'))
      .whereIn('s.hotel_id', hotelIds)
      .andWhere('s.session_type', SessionType.CALL)
      .whereNotNull('c.ended_at')
      .whereNull('later_c.id');
  }

  private selectCallColumns(query: Knex.QueryBuilder): Knex.QueryBuilder {
    return query.select(
      's.id',
      's.hotel_id',
      's.caller_phone_number',
      's.assistant_phone_number',
      'c.started_at',
      'c.ended_at',
      'c.summary',
      'c.intent',
      'c.recording_url',
      this.db.raw(`s.metadata->>'call_forwarded' AS call_forwarded`),
    );
  }

  async countCalls(hotelIds: string[], from: Date, to: Date): Promise<number> {
    const row = await this.endedCallsQuery(hotelIds)
      .andWhere('c.started_at', '>=', from.toISOString())
      .andWhere('c.started_at', '<', to.toISOString())
      .count('s.id as count')
      .first();
    return Number(row?.count ?? 0);
  }

  async listCalls(
    hotelIds: string[],
    from: Date,
    to: Date,
    offset: number,
    limit: number,
  ): Promise<GuestLogCallRow[]> {
    return this.selectCallColumns(
      this.endedCallsQuery(hotelIds)
        .andWhere('c.started_at', '>=', from.toISOString())
        .andWhere('c.started_at', '<', to.toISOString()),
    )
      .orderBy('c.started_at', 'desc')
      .orderBy('s.id', 'desc')
      .offset(offset)
      .limit(limit);
  }

  async findCall(
    hotelIds: string[],
    sessionId: string,
  ): Promise<GuestLogCallRow | null> {
    const row = await this.selectCallColumns(
      this.endedCallsQuery(hotelIds).andWhere('s.id', sessionId),
    )
      .orderBy('c.started_at', 'desc')
      .first();
    return row ?? null;
  }

  /** Sessions with at least one visible message: one holding only a copied call summary is no conversation. */
  private textSessionsQuery(
    hotelIds: string[],
    sessionTypes: readonly SessionType[],
  ): Knex.QueryBuilder {
    const withMessages = sessionsWithVisibleMessages(hotelIds, sessionTypes);
    return this.db('sessions as s')
      .whereIn('s.hotel_id', hotelIds)
      .whereIn('s.session_type', [...sessionTypes])
      .whereRaw(`s.id IN (${withMessages.sql})`, withMessages.bindings);
  }

  private conversationsQuery(
    hotelIds: string[],
    sessionTypes: readonly SessionType[],
    from: Date,
    to: Date,
  ): Knex.QueryBuilder {
    return this.textSessionsQuery(hotelIds, sessionTypes)
      .andWhere('s.created_at', '<', to.toISOString())
      .andWhereRaw('COALESCE(s.last_messaged_at, s.created_at) >= ?', [
        from.toISOString(),
      ]);
  }

  /** Conversations with any activity in [from, to): started before `to`, last message at or after `from`. */
  async countConversations(
    hotelIds: string[],
    sessionTypes: readonly SessionType[],
    from: Date,
    to: Date,
  ): Promise<number> {
    const row = await this.conversationsQuery(hotelIds, sessionTypes, from, to)
      .count('s.id as count')
      .first();
    return Number(row?.count ?? 0);
  }

  async listConversations(
    hotelIds: string[],
    sessionTypes: readonly SessionType[],
    from: Date,
    to: Date,
    offset: number,
    limit: number,
  ): Promise<GuestLogConversationRow[]> {
    return this.conversationsQuery(hotelIds, sessionTypes, from, to)
      .select(
        's.id',
        's.hotel_id',
        's.session_type',
        's.caller_phone_number',
        's.created_at',
        's.last_messaged_at',
      )
      .orderByRaw('COALESCE(s.last_messaged_at, s.created_at) DESC')
      .orderBy('s.id', 'desc')
      .offset(offset)
      .limit(limit);
  }

  async findConversation(
    hotelIds: string[],
    sessionTypes: readonly SessionType[],
    sessionId: string,
  ): Promise<GuestLogConversationRow | null> {
    const row = await this.textSessionsQuery(hotelIds, sessionTypes)
      .andWhere('s.id', sessionId)
      .select(
        's.id',
        's.hotel_id',
        's.session_type',
        's.caller_phone_number',
        's.created_at',
        's.last_messaged_at',
      )
      .first();
    return row ?? null;
  }

  /** Guest and agent lines (tool-call and system rows and copied call summaries left out), oldest first. */
  async findTranscript(sessionId: string): Promise<GuestLogMessageRow[]> {
    const join = summaryCopyJoin('m', 's');
    const where = visibleMessageWhere('m');
    return this.db('conversation_messages as m')
      .join('conversations as c', 'c.id', 'm.conversation_id')
      .join('sessions as s', 's.id', 'c.conversation_session_id')
      .joinRaw(join.sql, join.bindings)
      .where('c.conversation_session_id', sessionId)
      .whereRaw(where.sql, where.bindings)
      .select('m.role', 'm.message', 'm.timestamp')
      .orderBy('m.timestamp', 'asc')
      .orderBy('m.created_at', 'asc');
  }

  async countMessagesBySession(
    sessionIds: string[],
  ): Promise<GuestLogMessageCounts[]> {
    if (sessionIds.length === 0) return [];
    const join = summaryCopyJoin('m', 's');
    const where = visibleMessageWhere('m');
    const rows = await this.db('conversation_messages as m')
      .join('conversations as c', 'c.id', 'm.conversation_id')
      .join('sessions as s', 's.id', 'c.conversation_session_id')
      .joinRaw(join.sql, join.bindings)
      .whereIn('c.conversation_session_id', sessionIds)
      .whereRaw(where.sql, where.bindings)
      .groupBy('c.conversation_session_id')
      .select(
        'c.conversation_session_id as session_id',
        this.db.raw(
          'SUM(CASE WHEN m.role = ? THEN 1 ELSE 0 END) AS guest_messages',
          [ConversationMessageRole.USER],
        ),
        this.db.raw(
          'SUM(CASE WHEN m.role = ? AND NOT (m.message ~* ?) THEN 1 ELSE 0 END) AS agent_messages',
          [ConversationMessageRole.AI, MANAGER_REPLY_PATTERN],
        ),
        this.db.raw(
          'SUM(CASE WHEN m.role = ? AND m.message ~* ? THEN 1 ELSE 0 END) AS staff_messages',
          [ConversationMessageRole.AI, MANAGER_REPLY_PATTERN],
        ),
        this.db.raw('MAX(m.timestamp) AS last_message_at'),
      );
    return rows.map((row: Record<string, unknown>) => ({
      session_id: String(row.session_id),
      guest_messages: Number(row.guest_messages ?? 0),
      agent_messages: Number(row.agent_messages ?? 0),
      staff_messages: Number(row.staff_messages ?? 0),
      last_message_at: (row.last_message_at as Date | string | null) ?? null,
    }));
  }

  async countEscalationsBySession(
    hotelIds: string[],
    sessionIds: string[],
  ): Promise<Map<string, number>> {
    if (sessionIds.length === 0) return new Map();
    const rows = await this.db('escalations')
      .whereIn('hotel_id', hotelIds)
      .whereIn('session_id', sessionIds)
      .groupBy('session_id')
      .select('session_id')
      .count('id as count');
    return new Map(
      rows.map((row: Record<string, unknown>) => [
        String(row.session_id),
        Number(row.count ?? 0),
      ]),
    );
  }

  async findEscalationsBySession(
    hotelIds: string[],
    sessionId: string,
  ): Promise<GuestLogEscalationRow[]> {
    return this.db('escalations')
      .whereIn('hotel_id', hotelIds)
      .andWhere('session_id', sessionId)
      .select(
        'id',
        'session_id',
        'created_at',
        'full_name',
        'phone_number',
        'message',
        'status',
      )
      .orderBy('created_at', 'asc');
  }

  /** A reservation belongs to reservations.hotel_id, which must be one of `hotelIds`, whatever its session's hotel. */
  async findReservationsBySessions(
    hotelIds: string[],
    sessionIds: string[],
  ): Promise<GuestLogReservationRow[]> {
    if (sessionIds.length === 0) return [];
    return this.db('reservations')
      .whereIn('hotel_id', hotelIds)
      .whereIn('session_id', sessionIds)
      .select(
        'session_id',
        'booking_id',
        'status',
        'payment_status',
        'check_in',
        'check_out',
        'created_at',
      )
      .orderBy('created_at', 'asc');
  }

  /**
   * The day buckets as a typed VALUES table `d`, with `timestamptz` bounds. The times they are
   * compared with are `timestamptz` in prod, so nothing there reads the DB session TimeZone. The
   * migrations create some of them as `timestamp`: the queries cast those to `timestamptz`, which
   * is right only while the session TimeZone is UTC.
   */
  private bucketsTable(buckets: GuestLogDayBucket[]): {
    sql: string;
    bindings: Knex.RawBinding[];
    rangeStart: string;
    rangeEnd: string;
  } {
    const rows = buckets
      .map(() => '(?::uuid, ?::text, ?::timestamptz, ?::timestamptz)')
      .join(', ');
    const bindings = buckets.flatMap((b) => [
      b.hotel_id,
      b.day,
      b.start.toISOString(),
      b.end.toISOString(),
    ]);
    const starts = buckets.map((b) => b.start.getTime());
    const ends = buckets.map((b) => b.end.getTime());
    return {
      sql: `(VALUES ${rows}) AS d(hotel_id, day, start_tz, end_tz)`,
      bindings,
      rangeStart: new Date(Math.min(...starts)).toISOString(),
      rangeEnd: new Date(Math.max(...ends)).toISOString(),
    };
  }

  /** Ended calls by the day their latest ended conversation started (as endedCallsQuery). */
  async getDailyCalls(
    buckets: GuestLogDayBucket[],
  ): Promise<GuestLogDailyCallRow[]> {
    if (buckets.length === 0) return [];
    const d = this.bucketsTable(buckets);
    const result = await this.db.raw(
      `
      SELECT d.hotel_id, d.day,
        COUNT(s.id) AS calls,
        COALESCE(SUM(GREATEST(EXTRACT(EPOCH FROM c.ended_at) - EXTRACT(EPOCH FROM c.started_at), 0)), 0) AS call_seconds,
        SUM(CASE WHEN s.metadata->>'call_forwarded' = 'true' THEN 1 ELSE 0 END) AS calls_transferred
      FROM ${d.sql}
      JOIN sessions s ON s.hotel_id = d.hotel_id
      JOIN conversations c ON c.conversation_session_id = s.id
      ${laterEndedConversationJoin('c', 'later_c')}
      WHERE s.session_type = ?
        AND c.ended_at IS NOT NULL
        AND later_c.id IS NULL
        AND c.started_at >= d.start_tz AND c.started_at < d.end_tz
        AND c.started_at >= ? AND c.started_at < ?
      GROUP BY d.hotel_id, d.day
      `,
      [...d.bindings, SessionType.CALL, d.rangeStart, d.rangeEnd],
    );
    return rowsOf<Record<string, unknown>>(result).map((row) => ({
      hotel_id: String(row.hotel_id),
      day: String(row.day),
      calls: Number(row.calls ?? 0),
      call_seconds: Number(row.call_seconds ?? 0),
      calls_transferred: Number(row.calls_transferred ?? 0),
    }));
  }

  /** Text conversations (with a visible message) by the day they started. */
  async getDailyConversations(
    buckets: GuestLogDayBucket[],
  ): Promise<GuestLogDailySessionTypeRow[]> {
    if (buckets.length === 0) return [];
    const d = this.bucketsTable(buckets);
    const types = [...TEXT_CONVERSATION_SESSION_TYPES];
    const withMessages = sessionsWithVisibleMessages(
      [...new Set(buckets.map((b) => b.hotel_id))],
      types,
    );
    const result = await this.db.raw(
      `
      SELECT d.hotel_id, d.day, s.session_type, COUNT(s.id) AS conversations
      FROM ${d.sql}
      JOIN sessions s ON s.hotel_id = d.hotel_id
      WHERE s.session_type IN (${types.map(() => '?').join(', ')})
        AND s.created_at::timestamptz >= d.start_tz AND s.created_at::timestamptz < d.end_tz
        AND s.created_at >= ? AND s.created_at < ?
        AND s.id IN (${withMessages.sql})
      GROUP BY d.hotel_id, d.day, s.session_type
      `,
      [
        ...d.bindings,
        ...types,
        d.rangeStart,
        d.rangeEnd,
        ...withMessages.bindings,
      ],
    );
    return rowsOf<Record<string, unknown>>(result).map((row) => ({
      hotel_id: String(row.hotel_id),
      day: String(row.day),
      session_type: String(row.session_type),
      conversations: Number(row.conversations ?? 0),
    }));
  }

  /** Text messages by the day they were sent; staff replies and copied call summaries are not agent messages. */
  async getDailyTextMessages(
    buckets: GuestLogDayBucket[],
  ): Promise<GuestLogDailyTextMessageRow[]> {
    if (buckets.length === 0) return [];
    const d = this.bucketsTable(buckets);
    const types = [...TEXT_CONVERSATION_SESSION_TYPES];
    const join = summaryCopyJoin('m', 's');
    const where = visibleMessageWhere('m');
    const result = await this.db.raw(
      `
      SELECT d.hotel_id, d.day,
        SUM(CASE WHEN m.role = ? THEN 1 ELSE 0 END) AS guest_messages,
        SUM(CASE WHEN m.role = ? AND NOT (m.message ~* ?) THEN 1 ELSE 0 END) AS agent_messages
      FROM ${d.sql}
      JOIN sessions s ON s.hotel_id = d.hotel_id
      JOIN conversations c ON c.conversation_session_id = s.id
      JOIN conversation_messages m ON m.conversation_id = c.id
      ${join.sql}
      WHERE s.session_type IN (${types.map(() => '?').join(', ')})
        AND ${where.sql}
        AND m.timestamp::timestamptz >= d.start_tz AND m.timestamp::timestamptz < d.end_tz
        AND m.timestamp >= ? AND m.timestamp < ?
      GROUP BY d.hotel_id, d.day
      `,
      [
        ConversationMessageRole.USER,
        ConversationMessageRole.AI,
        MANAGER_REPLY_PATTERN,
        ...d.bindings,
        ...join.bindings,
        ...types,
        ...where.bindings,
        d.rangeStart,
        d.rangeEnd,
      ],
    );
    return rowsOf<Record<string, unknown>>(result).map((row) => ({
      hotel_id: String(row.hotel_id),
      day: String(row.day),
      guest_messages: Number(row.guest_messages ?? 0),
      agent_messages: Number(row.agent_messages ?? 0),
    }));
  }

  /** Staff messages (escalations) from any channel. */
  async getDailyEscalations(
    buckets: GuestLogDayBucket[],
  ): Promise<GuestLogDailyCountRow[]> {
    if (buckets.length === 0) return [];
    const d = this.bucketsTable(buckets);
    const result = await this.db.raw(
      `
      SELECT d.hotel_id, d.day, COUNT(e.id) AS count
      FROM ${d.sql}
      JOIN escalations e ON e.hotel_id = d.hotel_id
      WHERE e.created_at::timestamptz >= d.start_tz AND e.created_at::timestamptz < d.end_tz
        AND e.created_at >= ? AND e.created_at < ?
      GROUP BY d.hotel_id, d.day
      `,
      [...d.bindings, d.rangeStart, d.rangeEnd],
    );
    return rowsOf<Record<string, unknown>>(result).map((row) => ({
      hotel_id: String(row.hotel_id),
      day: String(row.day),
      count: Number(row.count ?? 0),
    }));
  }

  /**
   * Reservation rows the AI agent created (from a voice or text session), counted for
   * reservations.hotel_id like everywhere else in these endpoints, whatever the session's hotel.
   * Multi-room bookings come back as one row per room; the caller groups them by booking.
   */
  async getDailyAgentReservations(
    buckets: GuestLogDayBucket[],
  ): Promise<GuestLogDailyReservationRow[]> {
    if (buckets.length === 0) return [];
    const d = this.bucketsTable(buckets);
    const types = [...AGENT_BOOKING_SESSION_TYPES];
    const result = await this.db.raw(
      `
      SELECT d.hotel_id, d.day, r.booking_id, r.status
      FROM ${d.sql}
      JOIN reservations r ON r.hotel_id = d.hotel_id
      JOIN sessions s ON s.id = r.session_id
      WHERE s.session_type IN (${types.map(() => '?').join(', ')})
        AND r.created_at::timestamptz >= d.start_tz AND r.created_at::timestamptz < d.end_tz
        AND r.created_at >= ? AND r.created_at < ?
      `,
      [...d.bindings, ...types, d.rangeStart, d.rangeEnd],
    );
    return rowsOf<Record<string, unknown>>(result).map((row) => ({
      hotel_id: String(row.hotel_id),
      day: String(row.day),
      booking_id: String(row.booking_id),
      status: String(row.status),
    }));
  }
}
