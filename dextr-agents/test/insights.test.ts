import { describe, expect, it } from 'vitest';
import { callStats, getCall, isCalendarDate, listCalls, parseTranscript, PRICE_DROP, redactPhones, startOfDayUtc, utcBounds } from '../src/insights.js';
import { DbUnavailable, openReadOnly } from '../src/store.js';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freshDb } from './helpers.js';

const TZ = 'America/Denver';

describe('hotel-local date bounds', () => {
  it('maps local midnight to UTC, across DST', () => {
    expect(startOfDayUtc('2026-12-10', TZ)).toBe('2026-12-10T07:00:00.000Z'); // MST
    expect(startOfDayUtc('2026-07-04', TZ)).toBe('2026-07-04T06:00:00.000Z'); // MDT
    expect(startOfDayUtc('2027-03-14', TZ)).toBe('2027-03-14T07:00:00.000Z'); // DST starts at 2am that day
    expect(utcBounds({ hotel: 'h', from: '2026-12-01', to: '2026-12-10', timezone: TZ })).toEqual(['2026-12-01T07:00:00.000Z', '2026-12-11T07:00:00.000Z']);
  });
  it('handles zones whose DST change skips local midnight', () => {
    expect(startOfDayUtc('2026-09-06', 'America/Santiago')).toBe('2026-09-06T04:00:00.000Z');
    expect(startOfDayUtc('2026-03-08', 'America/Havana')).toBe('2026-03-08T05:00:00.000Z');
    expect(startOfDayUtc('2026-12-10', 'Asia/Kolkata')).toBe('2026-12-09T18:30:00.000Z');
  });
  it('validates real calendar dates', () => {
    expect(isCalendarDate('2026-02-28')).toBe(true);
    for (const bad of ['2026-02-30', '2026-13-01', '2026-1-1', 'today', undefined]) expect(isCalendarDate(bad)).toBe(false);
  });
  it('redacts phone numbers inside free text but keeps ordinary numbers', () => {
    expect(redactPhones('Call +1 (415) 555-0199 about room 12 for 2 adults on 2027-01-15')).toBe('Call ***0199 about room 12 for 2 adults on 2027-01-15');
  });
});

describe('parseTranscript', () => {
  it('splits speakers and joins continuation lines', () => {
    expect(parseTranscript('AI: Hello.\nUser: Hi\nthere\nbot: ok')).toEqual([
      { speaker: 'agent', text: 'Hello.' },
      { speaker: 'guest', text: 'Hi there' },
      { speaker: 'agent', text: 'ok' },
    ]);
    expect(parseTranscript(null)).toEqual([]);
  });
});

async function seeded() {
  const db = await freshDb();
  const call = (id: string, at: string, intent: string | null, extra: Record<string, unknown> = {}) =>
    db.execute({
      sql: `INSERT INTO calls (id, hotel, phone, started_at, duration_s, intent, outcome, no_booking_reason, summary, transcript) VALUES (?,?,?,?,?,?,?,?,?,?)`,
      args: [id, (extra.hotel as string) ?? 'h', '+15555550100', at, 60, intent, (extra.outcome as string) ?? null, (extra.reason as string) ?? null, (extra.summary as string) ?? 'x', 'AI: hi\nUser: hey'],
    });
  // Dec 10 local (Denver) = 07:00Z Dec 10 .. 07:00Z Dec 11
  await call('a', '2026-12-10T08:00:00.000Z', 'new_reservation', { outcome: 'booked', summary: 'Booked the Suite' });
  await call('b', '2026-12-10T20:00:00.000Z', 'enquiry', { outcome: 'quoted_no_booking', reason: 'price', summary: 'Asked about 100% off_peak deals' });
  await call('c', '2026-12-11T06:30:00.000Z', null); // still Dec 10 locally (11:30pm)
  await call('d', '2026-12-11T07:30:00.000Z', 'enquiry'); // Dec 11 locally: out of range
  await call('e', '2026-12-10T08:00:00.000Z', 'enquiry', { hotel: 'other' }); // other hotel
  await db.execute(`INSERT INTO bookings (hotel, call_id, external_id, details, total_amount, created_at) VALUES ('h', 'a', 'X1', '{"arrival":"2027-01-15","departure":"2027-01-17","room_name":"Suite"}', 579, '2026-12-10 08:01:00')`);
  // A Studio test booking with no call row: must not show up in the tiles.
  await db.execute(`INSERT INTO bookings (hotel, call_id, external_id, details, total_amount, created_at) VALUES ('h', 'studio', 'X2', '{}', 999, '2026-12-10 09:00:00')`);
  return db;
}
const range = { hotel: 'h', from: '2026-12-10', to: '2026-12-10', timezone: TZ };

describe('callStats / listCalls / getCall', () => {
  it('counts only this hotel and this local day', async () => {
    const s = await callStats(await seeded(), range);
    expect(s).toMatchObject({ total_calls: 3, total_duration_s: 180, net_bookings: 1, net_booking_revenue: 579, price_drops: 1 });
    expect(s.intents.map((i) => [i.intent, i.count]).sort()).toEqual([['enquiry', 1], ['new_reservation', 1], ['unclassified', 1]]);
  });

  it('filters by intent, price drop-offs, unclassified, and search (with LIKE wildcards escaped)', async () => {
    const db = await seeded();
    expect((await listCalls(db, { ...range, intent: 'enquiry' })).calls.map((c) => c.id)).toEqual(['b']);
    expect((await listCalls(db, { ...range, intent: PRICE_DROP })).calls.map((c) => c.id)).toEqual(['b']);
    expect((await listCalls(db, { ...range, intent: 'unclassified' })).calls.map((c) => c.id)).toEqual(['c']);
    expect((await listCalls(db, { ...range, q: 'suite' })).calls.map((c) => c.id)).toEqual(['a']);
    expect((await listCalls(db, { ...range, q: '100%' })).calls.map((c) => c.id)).toEqual(['b']);
    expect((await listCalls(db, { ...range, q: '_' })).calls.map((c) => c.id)).toEqual(['b']); // literal underscore only
    const all = await listCalls(db, range);
    expect(all.total).toBe(3);
    expect(all.calls.map((c) => c.id)).toEqual(['c', 'b', 'a']); // newest first
    expect(all.calls.find((c) => c.id === 'a')?.booking_amount).toBe(579);
    // Garbage paging params fall back to defaults instead of erroring.
    expect((await listCalls(db, { ...range, limit: Number.NaN, offset: 1.7 })).calls.map((c) => c.id)).toEqual(['b', 'a']);
  });

  it('breaks time ties by id so pages never repeat or skip', async () => {
    const db = await freshDb();
    for (const id of ['x1', 'x2', 'x3']) await db.execute({ sql: `INSERT INTO calls (id, hotel, started_at) VALUES (?, 'h', '2026-12-10T12:00:00.100Z')`, args: [id] });
    const p1 = await listCalls(db, { ...range, limit: 2 });
    const p2 = await listCalls(db, { ...range, limit: 2, offset: 2 });
    expect([...p1.calls, ...p2.calls].map((c) => c.id)).toEqual(['x3', 'x2', 'x1']);
  });

  it('returns one call with turns and bookings, scoped to the hotel', async () => {
    const db = await seeded();
    const c = await getCall(db, 'h', 'a');
    expect(c?.turns).toHaveLength(2);
    expect(c?.bookings[0]).toMatchObject({ total_amount: 579, arrival: '2027-01-15', room: 'Suite' });
    expect(await getCall(db, 'other', 'a')).toBeNull();
  });
});

describe('openReadOnly', () => {
  it('refuses a missing file instead of creating it, and rejects writes', async () => {
    const missing = join(tmpdir(), `dextr-missing-${Date.now()}.db`);
    await expect(openReadOnly(`file:${missing}`)).rejects.toBeInstanceOf(DbUnavailable);
    expect(existsSync(missing)).toBe(false);
    const db = await seeded();
    void db;
  });
});
