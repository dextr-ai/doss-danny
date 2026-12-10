// Caller personalization: turns a caller's history at one hotel into a greeting and a short
// context block for Danny's prompt. Pure functions, plus loadCallerHistory/callerSetup for I/O.
//
// Privacy: caller ID can be spoofed, so the context never carries confirmation numbers or the
// text of past messages, and Danny's prompt requires the caller to state their full name and
// check-in date before it discusses any of it. History is keyed by caller ID (phoneKey), never by
// a number someone says on a call.
import type { Client } from '@libsql/client';
import { phoneKey } from '../phone.js';

export type PastCall = { started_at: string; summary: string | null; outcome: string | null; guest_name: string | null };
export type PastBooking = { created_at: string; guest_name: string | null; details: string };
export type PastMessage = { created_at: string; guest_name: string | null; status: string };
export type CallerHistory = { calls: PastCall[]; bookings: PastBooking[]; messages: PastMessage[] };

type BookingDetails = { arrival?: string; departure?: string; adults?: number; children?: number; pets?: number; room_name?: string };

export type CallerProfile = {
  returning: boolean;
  name?: string;
  firstName?: string;
  upcoming: { arrival: string; departure: string; room?: string; guests: string }[];
  recentCalls: { date: string; summary: string }[];
  openMessages: { date: string }[];
  totalCalls: number;
};

/** A stored timestamp (ISO or SQLite "YYYY-MM-DD HH:MM:SS", both UTC) as a date in the hotel's time zone. */
export function hotelDate(ts: string, timezone: string): string {
  const iso = ts.includes('T') ? ts : `${ts.replace(' ', 'T')}Z`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? ts.slice(0, 10) : new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(d);
}

const parse = (s: string): BookingDetails => {
  try {
    return JSON.parse(s) as BookingDetails;
  } catch {
    return {};
  }
};

/** Text that came from a caller goes into a system prompt: one line, no template syntax, bounded. */
export function sanitizeNote(text: string, max = 200): string {
  const flat = text.replace(/[{}%<>`]/g, '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

const cleanName = (name: string | null | undefined) => {
  const n = name ? sanitizeNote(name, 60) : '';
  return n && !/^(unknown|n\/a|none|guest|caller|test)$/i.test(n) ? n : undefined;
};

/** Summarises a caller's history. Inputs are newest first; `today` is the hotel's date (YYYY-MM-DD). */
export function buildCallerProfile(h: CallerHistory, today: string, timezone: string): CallerProfile {
  // Most trustworthy name first: a booking, then what the call summary extracted, then a message.
  const name = [...h.bookings.map((b) => b.guest_name), ...h.calls.map((c) => c.guest_name), ...h.messages.map((m) => m.guest_name)]
    .map(cleanName)
    .find(Boolean);
  const upcoming = h.bookings
    .map((b) => parse(b.details))
    .filter((d) => d.arrival && d.departure && d.departure >= today)
    .sort((x, y) => x.arrival!.localeCompare(y.arrival!))
    .slice(0, 2)
    .map((d) => ({
      arrival: d.arrival!,
      departure: d.departure!,
      room: d.room_name ? sanitizeNote(d.room_name, 60) : undefined,
      guests: [`${d.adults ?? '?'} adult(s)`, d.children ? `${d.children} child(ren)` : '', d.pets ? `${d.pets} pet(s)` : ''].filter(Boolean).join(', '),
    }));
  return {
    returning: h.calls.length + h.bookings.length + h.messages.length > 0,
    name,
    firstName: name?.split(' ')[0],
    upcoming,
    recentCalls: h.calls
      .filter((c) => c.summary)
      .slice(0, 3)
      .map((c) => ({ date: hotelDate(c.started_at, timezone), summary: sanitizeNote(`${c.summary}${c.outcome ? ` (${c.outcome})` : ''}`) })),
    openMessages: h.messages
      .filter((m) => m.status === 'open')
      .slice(0, 2)
      .map((m) => ({ date: hotelDate(m.created_at, timezone) })),
    totalCalls: h.calls.length,
  };
}

/** The private notes Danny gets in its system prompt (inside <caller_notes>). */
export function callerContextText(p: CallerProfile): string {
  if (!p.returning) return 'First-time caller: no previous calls, bookings or messages from this number.';
  const lines = [
    `Returning caller${p.totalCalls ? ` (${p.totalCalls} previous call${p.totalCalls > 1 ? 's' : ''})` : ''}.${p.name ? ` Name on file: ${p.name}.` : ''}`,
    ...p.upcoming.map((u) => `Upcoming stay: ${u.arrival} to ${u.departure}${u.room ? `, ${u.room}` : ''}, ${u.guests}.`),
    ...p.recentCalls.map((c) => `Call on ${c.date}: ${c.summary}`),
    ...p.openMessages.map((m) => `Has an open message for the team from ${m.date}.`),
  ];
  return lines.join('\n');
}

/** A personalised first line for a returning caller we know by name, or undefined to use the default. */
export function returningGreeting(p: CallerProfile, opts: { hotelName: string; agentName: string; greetByName: boolean; template?: string }): string | undefined {
  if (!opts.greetByName || !p.firstName) return undefined;
  const template = opts.template ?? `Hi {{first_name}}, welcome back to ${opts.hotelName}, ${opts.agentName} speaking on a recorded line. How can I help you today?`;
  return template.replace(/\{\{\s*first_name\s*\}\}/g, p.firstName);
}

/** Reads the history for a caller-ID key at one hotel, newest first, within the retention window. */
export async function loadCallerHistory(db: Client, hotel: string, key: string, retentionDays: number): Promise<CallerHistory> {
  const since = `-${retentionDays} days`;
  // datetime() normalises ISO ("...T...Z") and SQLite timestamps so comparison and ordering are by time.
  const [calls, bookings, messages] = await Promise.all([
    db.execute({
      sql: `SELECT started_at, summary, outcome, guest_name FROM calls
            WHERE hotel = ? AND phone_key = ? AND datetime(COALESCE(started_at, created_at)) >= datetime('now', ?)
            ORDER BY datetime(COALESCE(started_at, created_at)) DESC LIMIT 20`,
      args: [hotel, key, since],
    }),
    db.execute({
      sql: `SELECT created_at, guest_name, details FROM bookings
            WHERE hotel = ? AND phone_key = ? AND status IN ('booked', 'modified') AND datetime(created_at) >= datetime('now', ?) ORDER BY datetime(created_at) DESC LIMIT 10`,
      args: [hotel, key, since],
    }),
    db.execute({
      sql: `SELECT created_at, guest_name, status FROM messages
            WHERE hotel = ? AND phone_key = ? AND datetime(created_at) >= datetime('now', ?) ORDER BY datetime(created_at) DESC LIMIT 10`,
      args: [hotel, key, since],
    }),
  ]);
  return {
    calls: calls.rows as unknown as PastCall[],
    bookings: bookings.rows as unknown as PastBooking[],
    messages: messages.rows as unknown as PastMessage[],
  };
}

export const NO_HISTORY = 'No caller history available for this call.';

export type CallerSetup = { context: string; name?: string; firstMessage?: string };
export type PersonalizationConfig = { enabled: boolean; greet_by_name: boolean; retention_days: number; returning_greeting?: string };

/** Looks up a caller and builds what Danny needs at pickup. Withheld numbers get no history. */
export async function callerSetup(
  db: Client,
  opts: { hotel: string; hotelName: string; agentName: string; timezone: string; today: string; phone?: string; personalization: PersonalizationConfig },
): Promise<CallerSetup> {
  const p = opts.personalization;
  const key = phoneKey(opts.phone);
  if (!p.enabled || !key) return { context: NO_HISTORY };
  const profile = buildCallerProfile(await loadCallerHistory(db, opts.hotel, key, p.retention_days), opts.today, opts.timezone);
  return {
    context: callerContextText(profile),
    name: profile.name,
    firstMessage: returningGreeting(profile, { hotelName: opts.hotelName, agentName: opts.agentName, greetByName: p.greet_by_name, template: p.returning_greeting }),
  };
}

/**
 * Resolves to `fallback` if `work` hasn't settled within `ms`. This bounds async waits only: it can't
 * interrupt synchronous work already running on the event loop, so keep lookups to indexed queries.
 */
export function withTimeout<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([work, new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms).unref?.())]);
}
