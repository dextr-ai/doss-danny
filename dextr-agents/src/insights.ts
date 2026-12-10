// Call insights over Danny's operational data. One module for the calls dashboard and DOSS,
// so both always show the same numbers. Hotel-scope reads of guest-scope data; read-only.
import type { Client } from '@libsql/client';

export const INTENT_LABELS: Record<string, string> = {
  new_reservation: 'New Reservation',
  modify_reservation: 'Modify Reservation',
  cancellation: 'Cancellation',
  enquiry: 'Enquiry',
  callback: 'Callback',
  complaint: 'Complaint',
  other: 'Other',
  unclassified: 'Not classified yet',
};
/** Pseudo-intent filter: asked about a stay, didn't book because of price. */
export const PRICE_DROP = 'unsuccessful_price';

export type Range = { hotel: string; from: string; to: string; timezone: string }; // from/to: hotel-local YYYY-MM-DD, inclusive

// ---- hotel-local dates → UTC instants ----

function tzOffsetMs(timezone: string, at: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const v = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return Date.UTC(+v.year, +v.month - 1, +v.day, +v.hour, +v.minute, +v.second) - at.getTime();
}

const localDate = (t: number, timezone: string) => new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date(t));

/** The UTC instant (ISO) of the first moment of `date` in `timezone` (local midnight, or later if DST skips it). */
export function startOfDayUtc(date: string, timezone: string): string {
  const naive = Date.parse(`${date}T00:00:00Z`);
  let t = naive - tzOffsetMs(timezone, new Date(naive));
  t = naive - tzOffsetMs(timezone, new Date(t)); // second pass settles most DST edges
  // Zones that change DST at midnight: midnight may not exist, so step to the first instant of `date`.
  while (localDate(t, timezone) < date) t += 15 * 60_000;
  while (localDate(t - 15 * 60_000, timezone) === date) t -= 15 * 60_000;
  return new Date(t).toISOString();
}

/** True for a real calendar date in YYYY-MM-DD form (rejects 2026-02-30, 2026-13-01). */
export const isCalendarDate = (s: string | undefined): s is string =>
  !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

const nextDay = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** SQL bounds for a hotel-local date range, as [startInclusive, endExclusive] UTC ISO strings. */
export function utcBounds(r: Range): [string, string] {
  return [startOfDayUtc(r.from, r.timezone), startOfDayUtc(nextDay(r.to), r.timezone)];
}

const CALL_TIME = `datetime(COALESCE(c.started_at, c.created_at))`;

// ---- stats ----

export type CallStats = {
  total_calls: number;
  total_duration_s: number;
  net_bookings: number;
  net_booking_revenue: number;
  price_drops: number;
  intents: { intent: string; label: string; count: number }[];
  outcomes: { outcome: string; count: number }[];
};

export async function callStats(db: Client, r: Range): Promise<CallStats> {
  const [start, end] = utcBounds(r);
  const where = `c.hotel = ? AND ${CALL_TIME} >= datetime(?) AND ${CALL_TIME} < datetime(?)`;
  const args = [r.hotel, start, end];
  const [totals, intents, outcomes, bookings] = await Promise.all([
    db.execute({
      sql: `SELECT COUNT(*) n, COALESCE(SUM(duration_s), 0) secs, SUM(CASE WHEN no_booking_reason = 'price' THEN 1 ELSE 0 END) price FROM calls c WHERE ${where}`,
      args,
    }),
    db.execute({ sql: `SELECT COALESCE(intent, 'unclassified') intent, COUNT(*) n FROM calls c WHERE ${where} GROUP BY 1 ORDER BY 2 DESC`, args }),
    db.execute({ sql: `SELECT COALESCE(outcome, 'unclassified') outcome, COUNT(*) n FROM calls c WHERE ${where} GROUP BY 1 ORDER BY 2 DESC`, args }),
    // Bookings made on the calls in this window, so tiles always add up to the call log.
    db.execute({
      sql: `SELECT COUNT(*) n, COALESCE(SUM(b.total_amount), 0) revenue FROM bookings b JOIN calls c ON c.id = b.call_id WHERE ${where}`,
      args,
    }),
  ]);
  const t = totals.rows[0];
  return {
    total_calls: Number(t.n),
    total_duration_s: Math.round(Number(t.secs)),
    net_bookings: Number(bookings.rows[0].n),
    net_booking_revenue: Math.round(Number(bookings.rows[0].revenue) * 100) / 100,
    price_drops: Number(t.price ?? 0),
    intents: intents.rows.map((x) => ({ intent: String(x.intent), label: INTENT_LABELS[String(x.intent)] ?? String(x.intent), count: Number(x.n) })),
    outcomes: outcomes.rows.map((x) => ({ outcome: String(x.outcome), count: Number(x.n) })),
  };
}

// ---- call list ----

export type CallRow = {
  id: string;
  started_at: string | null;
  phone: string | null;
  duration_s: number | null;
  intent: string | null;
  outcome: string | null;
  no_booking_reason: string | null;
  guest_name: string | null;
  summary: string | null;
  booking_amount: number;
};

export async function listCalls(
  db: Client,
  r: Range & { intent?: string; q?: string; limit?: number; offset?: number },
): Promise<{ total: number; calls: CallRow[] }> {
  const [start, end] = utcBounds(r);
  const conds = [`c.hotel = ?`, `${CALL_TIME} >= datetime(?)`, `${CALL_TIME} < datetime(?)`];
  const args: (string | number)[] = [r.hotel, start, end];
  if (r.intent === PRICE_DROP) conds.push(`c.no_booking_reason = 'price'`);
  else if (r.intent === 'unclassified') conds.push(`c.intent IS NULL`);
  else if (r.intent) {
    conds.push(`c.intent = ?`);
    args.push(r.intent);
  }
  if (r.q?.trim()) {
    const like = `%${r.q.trim().replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    conds.push(`(c.summary LIKE ? ESCAPE '\\' OR c.transcript LIKE ? ESCAPE '\\' OR c.guest_name LIKE ? ESCAPE '\\' OR c.phone LIKE ? ESCAPE '\\')`);
    args.push(like, like, like, like);
  }
  const where = conds.join(' AND ');
  const int = (n: number | undefined, dflt: number) => (n !== undefined && Number.isFinite(n) ? Math.trunc(n) : dflt);
  const limit = Math.min(Math.max(int(r.limit, 50), 1), 200);
  const offset = Math.max(int(r.offset, 0), 0);
  const [count, rows] = await Promise.all([
    db.execute({ sql: `SELECT COUNT(*) n FROM calls c WHERE ${where}`, args }),
    db.execute({
      sql: `SELECT c.id, COALESCE(c.started_at, c.created_at) started_at, c.phone, c.duration_s, c.intent, c.outcome, c.no_booking_reason, c.guest_name, c.summary,
                   COALESCE((SELECT SUM(b.total_amount) FROM bookings b WHERE b.call_id = c.id), 0) booking_amount
            FROM calls c WHERE ${where} ORDER BY ${CALL_TIME} DESC, c.id DESC LIMIT ? OFFSET ?`,
      args: [...args, limit, offset],
    }),
  ]);
  return { total: Number(count.rows[0].n), calls: rows.rows as unknown as CallRow[] };
}

// ---- one call ----

export type TranscriptTurn = { speaker: 'agent' | 'guest' | 'other'; text: string };

/** Splits Vapi's plain transcript ("AI: ...\nUser: ...") into turns; continuation lines join the previous turn. */
export function parseTranscript(transcript: string | null): TranscriptTurn[] {
  const turns: TranscriptTurn[] = [];
  for (const line of (transcript ?? '').split('\n')) {
    const m = line.match(/^\s*(AI|User|bot|user|assistant|customer)\s*:\s*(.*)$/i);
    if (m) turns.push({ speaker: /^(ai|bot|assistant)$/i.test(m[1]) ? 'agent' : 'guest', text: m[2].trim() });
    else if (line.trim() && turns.length) turns[turns.length - 1].text += ` ${line.trim()}`;
    else if (line.trim()) turns.push({ speaker: 'other', text: line.trim() });
  }
  return turns;
}

export async function getCall(db: Client, hotel: string, id: string) {
  const call = (
    await db.execute({
      sql: `SELECT id, COALESCE(started_at, created_at) started_at, ended_at, ended_reason, phone, duration_s, cost, intent, outcome, no_booking_reason, guest_name, summary, transcript
            FROM calls WHERE hotel = ? AND id = ?`,
      args: [hotel, id],
    })
  ).rows[0];
  if (!call) return null;
  const [bookings, messages] = await Promise.all([
    db.execute({ sql: `SELECT created_at, guest_name, pms_reservation_id, total_amount, details FROM bookings WHERE hotel = ? AND call_id = ?`, args: [hotel, id] }),
    db.execute({ sql: `SELECT created_at, guest_name, phone, reason, status FROM messages WHERE hotel = ? AND call_id = ?`, args: [hotel, id] }),
  ]);
  const { transcript, ...rest } = call as unknown as CallRow & { transcript: string | null };
  return {
    ...rest,
    turns: parseTranscript(transcript),
    bookings: bookings.rows.map((b) => {
      let d: Record<string, unknown> = {};
      try {
        d = JSON.parse(String(b.details));
      } catch {
        /* ignore */
      }
      return { created_at: b.created_at, guest_name: b.guest_name, confirmation: b.pms_reservation_id, total_amount: b.total_amount, arrival: d.arrival, departure: d.departure, room: d.room_name, adults: d.adults, pets: d.pets };
    }),
    messages: messages.rows,
  };
}

/** Last 4 digits only, for places that don't need the full number (e.g. DOSS answers). */
export const maskPhone = (p: unknown) => (typeof p === 'string' && p.replace(/\D/g, '').length >= 4 ? `***${p.replace(/\D/g, '').slice(-4)}` : null);

/** Masks phone-number-like digit runs (7+ digits, with spaces/dashes/dots/parens) inside free text. */
export const redactPhones = (text: unknown): unknown =>
  typeof text === 'string'
    ? text.replace(/\+?\d[\d\s().-]{5,}\d/g, (m) => {
        if (/^\d{4}-\d{2}-\d{2}$/.test(m.trim())) return m; // a date, not a phone number
        const digits = m.replace(/\D/g, '');
        return digits.length >= 7 ? `***${digits.slice(-4)}` : m;
      })
    : text;
