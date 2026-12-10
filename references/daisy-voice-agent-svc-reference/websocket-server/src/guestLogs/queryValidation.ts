import { Request } from 'express';
import {
  GUEST_LOGS_DEFAULT_LIMIT,
  GUEST_LOGS_DEFAULT_RANGE_DAYS,
  GUEST_LOGS_MAX_LIMIT,
  GUEST_LOGS_MAX_RANGE_DAYS,
  GuestLogConversationChannel,
  GuestLogsErrorCode,
} from './contracts';

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
/** The space before an offset is a `+` that arrived URL-decoded (an unencoded `+05:30`). */
const DATE_TIME =
  /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+ -]\d{2}:\d{2})?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POSITIVE_INTEGER = /^\d+$/;
/**
 * The range the resolved from/to must fall in. Postgres has no year 0 and can't read the form JS
 * writes years past 9999 in, and dayjs misreads years under 100 when it cuts the day buckets,
 * which reach up to a day past `to`. Nothing here is older than 1970.
 */
const EARLIEST_FROM = Date.UTC(1970, 0, 1);
const LATEST_TO = Date.UTC(9999, 0, 1);

export const GUEST_LOG_CONVERSATION_CHANNELS: readonly GuestLogConversationChannel[] =
  ['sms', 'chat', 'email'];

/** Thrown by validation and services; the controller turns it into the public error body. */
export class GuestLogsRequestError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: GuestLogsErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'GuestLogsRequestError';
  }
}

export interface GuestLogDateRange {
  from: Date;
  /** Exclusive upper bound. */
  to: Date;
  /** The first day asked for, when `from` was a date (YYYY-MM-DD). */
  fromDay: string | null;
  /** The last day asked for (inclusive), when `to` was a date. */
  toDay: string | null;
}

export interface GuestLogPage {
  page: number;
  limit: number;
  offset: number;
}

type GuestLogQuery = Request['query'];

function invalid(message: string): GuestLogsRequestError {
  return new GuestLogsRequestError(400, 'invalid_request', message);
}

function singleValue(query: GuestLogQuery, name: string): string | undefined {
  const value = query[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw invalid(`${name} must be given once, as a plain value`);
  }
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

export function isUuid(value: string): boolean {
  return UUID.test(value);
}

function isRealDay(day: string): boolean {
  const parsed = new Date(`${day}T00:00:00.000Z`);
  return (
    !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day
  );
}

function addUtcDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

function parseBoundary(
  raw: string,
  name: string,
): { at: Date; day: string | null } {
  if (DATE_ONLY.test(raw)) {
    if (!isRealDay(raw)) throw invalid(`${name} is not a real date`);
    return { at: new Date(`${raw}T00:00:00.000Z`), day: raw };
  }
  const match = DATE_TIME.exec(raw);
  if (!match || !isRealDay(match[1])) {
    throw invalid(
      `${name} must be an ISO 8601 date (YYYY-MM-DD) or date-time (e.g. 2026-11-01T00:00:00Z)`,
    );
  }
  const at = new Date(match[4] ? raw.replace(' ', '+') : `${raw}Z`);
  if (Number.isNaN(at.getTime())) {
    throw invalid(`${name} is not a real date-time`);
  }
  return { at, day: null };
}

/**
 * from/to as ISO 8601 dates or date-times (no zone = UTC). A date `to` includes that whole
 * day. Defaults: to = now, from = to - GUEST_LOGS_DEFAULT_RANGE_DAYS.
 */
export function parseDateRange(
  query: GuestLogQuery,
  now: Date = new Date(),
  defaultRangeDays: number = GUEST_LOGS_DEFAULT_RANGE_DAYS,
): GuestLogDateRange {
  const fromRaw = singleValue(query, 'from');
  const toRaw = singleValue(query, 'to');
  const fromParsed = fromRaw ? parseBoundary(fromRaw, 'from') : null;
  const toParsed = toRaw ? parseBoundary(toRaw, 'to') : null;

  const to = toParsed
    ? toParsed.day
      ? addUtcDays(toParsed.at, 1)
      : toParsed.at
    : now;
  const from = fromParsed?.at ?? addUtcDays(to, -defaultRangeDays);
  const fromDay =
    fromParsed?.day ??
    (!fromParsed && toParsed?.day ? from.toISOString().slice(0, 10) : null);

  if (from.getTime() < EARLIEST_FROM || to.getTime() > LATEST_TO) {
    throw invalid('from and to must be between 1970-01-01 and 9998-12-31');
  }
  if (from.getTime() >= to.getTime()) {
    throw invalid('from must be before to');
  }
  if (to.getTime() - from.getTime() > GUEST_LOGS_MAX_RANGE_DAYS * DAY_MS) {
    throw invalid(
      `The date range can be at most ${GUEST_LOGS_MAX_RANGE_DAYS} days`,
    );
  }
  return { from, to, fromDay, toDay: toParsed?.day ?? null };
}

function parsePositiveInteger(
  query: GuestLogQuery,
  name: string,
  fallback: number,
  max?: number,
): number {
  const raw = singleValue(query, name);
  if (raw === undefined) return fallback;
  const value = POSITIVE_INTEGER.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(value) || value < 1) {
    throw invalid(`${name} must be a whole number of at least 1`);
  }
  if (max !== undefined && value > max) {
    throw invalid(`${name} can be at most ${max}`);
  }
  return value;
}

export function parsePage(query: GuestLogQuery): GuestLogPage {
  const page = parsePositiveInteger(query, 'page', 1);
  const limit = parsePositiveInteger(
    query,
    'limit',
    GUEST_LOGS_DEFAULT_LIMIT,
    GUEST_LOGS_MAX_LIMIT,
  );
  return { page, limit, offset: (page - 1) * limit };
}

export function parseConversationChannel(
  query: GuestLogQuery,
): GuestLogConversationChannel | undefined {
  const raw = singleValue(query, 'channel');
  if (raw === undefined) return undefined;
  const channel = GUEST_LOG_CONVERSATION_CHANNELS.find((c) => c === raw);
  if (!channel) {
    throw invalid(
      `channel must be one of ${GUEST_LOG_CONVERSATION_CHANNELS.join(', ')}`,
    );
  }
  return channel;
}
