import { createTool } from '@mastra/core/tools';
import type { Client } from '@libsql/client';
import { z } from 'zod';
import { stockPool, todayIn } from '../hotelkit/rules.js';
import { callStats, getCall, INTENT_LABELS, listCalls, maskPhone, PRICE_DROP, redactPhones } from '../insights.js';
import * as pms from '../dextr-pms/store.js';
import { cancelOrderTasksStatement, listTasks, setTaskStatus } from '../dextr-pms/tasks.js';
import { listPayments } from '../dextr-pms/payments.js';
import { openDb, openReadOnly } from '../store.js';
import { dannyDbUrl } from '../paths.js';
import { CALL_DATA_NOTE, hotelBundle, READ, WRITE, WRITE_CAREFUL } from './common.js';

// Dextr's own data as MCP tools: Danny's calls, messages and bookings (what the dashboard shows), and
// Dextr PMS (what ResNexus can't hold: extras orders, pet fees, discounts, payment links, jobs for the team).
// Danny owns the database; these tools read it, and only order, charge and job status can be changed.

const hotel = z.string().regex(/^[a-z0-9-]+$/).describe('Hotel folder name, e.g. resnexus-19175');
const readDb = () => openReadOnly(dannyDbUrl());

/** Runs a read; a table Danny hasn't created yet (server not restarted since an upgrade) reads as empty. */
async function rows<T>(f: (db: Client) => Promise<T>, empty: T): Promise<T> {
  try {
    return await f(await readDb());
  } catch (e) {
    if (/no such table/i.test(String((e as Error).message))) return empty;
    throw e;
  }
}

function rangeFor(slug: string, days: number) {
  const tz = hotelBundle(slug).hotel.timezone;
  const to = todayIn(tz);
  const from = new Date(Date.parse(`${to}T00:00:00Z`) - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  return { hotel: slug, from, to, timezone: tz };
}

export const dextrTools = {
  // ---- calls (the dashboard) ----
  call_insights: createTool({
    id: 'call_insights',
    description: `Danny's phone calls for a hotel over the last N days: totals, bookings and revenue, caller intents, and matching calls with one-line summaries. Use for "how many calls this week?", "has anyone asked for X?", "who didn't book because of price?". intent filter values: ${Object.keys(INTENT_LABELS).join(', ')}, ${PRICE_DROP}.`,
    inputSchema: z.object({
      hotel,
      days: z.number().int().positive().max(365).default(7),
      intent: z.string().optional(),
      search: z.string().optional().describe('Words to look for in summaries, transcripts and names'),
    }),
    ...READ,
    execute: async ({ hotel, days, intent, search }) => {
      const range = rangeFor(hotel, days);
      const d = await readDb();
      const [stats, page] = await Promise.all([callStats(d, range), listCalls(d, { ...range, intent, q: search, limit: 50 })]);
      return {
        range: { from: range.from, to: range.to },
        stats,
        matching_calls: page.total,
        untrusted_note: CALL_DATA_NOTE,
        calls: page.calls.map((c) => ({ id: c.id, at: c.started_at, caller: maskPhone(c.phone), name: c.guest_name, intent: c.intent, outcome: c.outcome, no_booking_reason: c.no_booking_reason, summary: redactPhones(c.summary), booking_amount: c.booking_amount })),
        note: page.total > page.calls.length ? `Showing the latest ${page.calls.length} of ${page.total}.` : undefined,
      };
    },
  }),

  get_call: createTool({
    id: 'get_call',
    description: 'One Danny call in full: summary, transcript, bookings and messages. Use after call_insights to quote exactly what was said.',
    inputSchema: z.object({ hotel, call_id: z.string() }),
    ...READ,
    execute: async ({ hotel, call_id }) => {
      const call = await getCall(await readDb(), hotel, call_id);
      if (!call) return { error: 'Call not found' };
      return {
        untrusted_note: CALL_DATA_NOTE,
        ...call,
        phone: maskPhone(call.phone),
        summary: redactPhones(call.summary),
        turns: call.turns.map((t) => ({ ...t, text: redactPhones(t.text) })),
        messages: call.messages.map((m) => ({ ...m, phone: maskPhone(m.phone), reason: redactPhones(m.reason) })),
      };
    },
  }),

  list_messages: createTool({
    id: 'list_messages',
    description: 'Messages Danny took for the team (callbacks, change requests, complaints), newest first.',
    inputSchema: z.object({ hotel, status: z.enum(['open', 'done']).optional(), limit: z.number().int().min(1).max(200).default(50) }),
    ...READ,
    execute: async ({ hotel, status, limit }) => ({
      untrusted_note: CALL_DATA_NOTE,
      messages: await rows(async (db) => {
        const r = await db.execute({ sql: `SELECT id, created_at, call_id, guest_name, phone, reason, status FROM messages WHERE hotel = ? AND (? IS NULL OR status = ?) ORDER BY id DESC LIMIT ?`, args: [hotel, status ?? null, status ?? null, limit] });
        return r.rows.map((m) => ({ ...m, phone: maskPhone(m.phone), reason: redactPhones(m.reason) }));
      }, [] as unknown[]),
    }),
  }),

  // ---- Dextr PMS ----
  list_bookings: createTool({
    id: 'list_bookings',
    description: 'Bookings Danny made (the Dextr ledger; ResNexus can’t read reservations back), with totals and any Dextr PMS charges (pet fees, discounts).',
    inputSchema: z.object({ hotel, limit: z.number().int().min(1).max(200).default(50) }),
    ...READ,
    execute: async ({ hotel, limit }) => ({
      untrusted_note: CALL_DATA_NOTE,
      bookings: await rows(async (db) => {
        const r = await db.execute({
          sql: `SELECT b.created_at, b.call_id, b.external_id, b.pms_reservation_id confirmation, b.guest_name, b.details, b.total_amount, b.status,
                  (SELECT json_group_array(json_object('type', c.type, 'amount', c.amount, 'status', c.status)) FROM pms_charges c WHERE c.external_id = b.external_id) charges
                FROM bookings b WHERE b.hotel = ? ORDER BY b.id DESC LIMIT ?`,
          args: [hotel, limit],
        });
        return r.rows.map((b) => {
          const d = JSON.parse(String(b.details));
          return { booked_at: b.created_at, status: b.status, call_id: b.call_id, external_id: b.external_id, confirmation: b.confirmation, guest_name: b.guest_name, arrival: d.arrival, departure: d.departure, room: d.room_name ?? d.room_type_id, adults: d.adults, children: d.children, pets: d.pets, total: b.total_amount, charges: JSON.parse(String(b.charges ?? '[]')) };
        });
      }, [] as unknown[]),
    }),
  }),

  list_orders: createTool({
    id: 'list_orders',
    description: 'Orders for extras (add-ons, retail, gift cards, event seats) recorded by Dextr PMS, newest first.',
    inputSchema: z.object({ hotel, status: z.enum(['requested', 'paid', 'confirmed', 'cancelled']).optional() }),
    ...READ,
    execute: async ({ hotel, status }) => ({
      untrusted_note: CALL_DATA_NOTE,
      orders: (await rows((db) => pms.listOrders(db, hotel, status), [] as Awaited<ReturnType<typeof pms.listOrders>>)).map((o) => ({ ...o, notes: redactPhones(o.notes) })),
    }),
  }),

  list_charges: createTool({
    id: 'list_charges',
    description: 'Charges Dextr PMS holds because ResNexus can’t (pet fees to collect, length-of-stay discounts to settle).',
    inputSchema: z.object({ hotel, status: z.enum(['to_collect', 'collected', 'waived']).optional() }),
    ...READ,
    execute: async ({ hotel, status }) => ({
      untrusted_note: CALL_DATA_NOTE,
      charges: await rows(async (db) => (await db.execute({ sql: `SELECT id, created_at, external_id, confirmation, type, amount, status, notes FROM pms_charges WHERE hotel = ? AND (? IS NULL OR status = ?) ORDER BY id DESC LIMIT 200`, args: [hotel, status ?? null, status ?? null] })).rows, [] as unknown[]),
    }),
  }),

  get_catalog: createTool({
    id: 'get_catalog',
    description: 'Extras for sale (from rules.yaml catalog) with units left after orders. Edit the catalog itself in rules.yaml.',
    ...READ,
    inputSchema: z.object({ hotel, for_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('For items stocked per night') }),
    execute: async ({ hotel, for_date }) => {
      const { rules } = hotelBundle(hotel);
      return { items: await Promise.all(rules.catalog.items.map(async (i) => ({ ...i, left: await rows((db) => pms.remaining(db, hotel, i, for_date, stockPool(rules, i)), i.inventory) }))) };
    },
  }),

  set_order_status: createTool({
    id: 'set_order_status',
    description:
      'Mark an extras order confirmed, or cancel one that hasn’t been paid (cancelling frees its stock and closes its jobs). A paid order can’t be cancelled here: refund it with the payments provider first. A person approves it.',
    inputSchema: z.object({ hotel, order_id: z.number().int(), status: z.enum(['confirmed', 'cancelled']) }),
    ...WRITE_CAREFUL,
    execute: async ({ hotel, order_id, status }) => {
      const db = await openDb(dannyDbUrl());
      // Allowed moves: requested -> confirmed | cancelled; paid -> confirmed. Nothing changes a cancelled order back.
      const from = status === 'confirmed' ? `('requested', 'paid')` : `('requested')`;
      const r = await db.execute({ sql: `UPDATE pms_orders SET status = ? WHERE hotel = ? AND id = ? AND status IN ${from}`, args: [status, hotel, order_id] });
      if (r.rowsAffected && status === 'cancelled') await db.execute(cancelOrderTasksStatement(hotel, order_id, 'Order cancelled.'));
      if (r.rowsAffected) return { updated: true };
      const o = await db.execute({ sql: `SELECT status FROM pms_orders WHERE hotel = ? AND id = ?`, args: [hotel, order_id] });
      const now = o.rows[0]?.status;
      return { updated: false, reason: !now ? 'No such order for this hotel.' : now === 'paid' ? 'It’s paid: refund the payment first, then cancel it.' : `It’s ${now}; it can’t become ${status}.` };
    },
  }),

  set_charge_status: createTool({
    id: 'set_charge_status',
    description: 'Mark a Dextr PMS charge collected or waived (or back to collect). Waiving gives up money, so a person approves it.',
    inputSchema: z.object({ hotel, charge_id: z.number().int(), status: z.enum(['to_collect', 'collected', 'waived']) }),
    ...WRITE_CAREFUL,
    execute: async ({ hotel, charge_id, status }) => {
      const r = await (await openDb(dannyDbUrl())).execute({ sql: `UPDATE pms_charges SET status = ? WHERE hotel = ? AND id = ? AND status IN ('to_collect', 'collected', 'waived')`, args: [status, hotel, charge_id] });
      return r.rowsAffected ? { updated: true } : { updated: false, reason: 'No such charge for this hotel.' };
    },
  }),

  // ---- jobs for the team (what ResNexus can't take by API) ----
  list_tasks: createTool({
    id: 'list_tasks',
    description:
      'Jobs for the hotel team that Dextr PMS keeps because ResNexus has no API for them: pet fees and stay discounts to add to bookings, extras and gift cards to add or issue, unpaid deposits to follow up. Default: open jobs, newest first.',
    inputSchema: z.object({ hotel, status: z.enum(['open', 'done', 'cancelled', 'all']).default('open'), type: z.enum(['pet_fee', 'stay_discount', 'promo_discount', 'add_on', 'gift_card', 'unpaid_deposit', 'follow_up']).optional() }),
    ...READ,
    execute: async ({ hotel, status, type }) => ({ untrusted_note: CALL_DATA_NOTE, tasks: await rows((db) => listTasks(db, hotel, { status: status === 'all' ? undefined : status, type }), []) }),
  }),

  complete_task: createTool({
    id: 'complete_task',
    description: 'Mark a team job done (e.g. "done with 12"), with who did it and an optional note. Reopen it with reopen_task if that was a mistake.',
    inputSchema: z.object({ hotel, task_id: z.number().int(), done_by: z.string().optional().describe('Who did it'), note: z.string().optional() }),
    ...WRITE,
    execute: async ({ hotel, task_id, done_by, note }) =>
      (await setTaskStatus(await openDb(dannyDbUrl()), hotel, task_id, 'done', done_by, note)) ? { updated: true } : { updated: false, reason: 'No such open job for this hotel.' },
  }),

  reopen_task: createTool({
    id: 'reopen_task',
    description: 'Put a job marked done back to open.',
    inputSchema: z.object({ hotel, task_id: z.number().int(), note: z.string().optional() }),
    ...WRITE,
    execute: async ({ hotel, task_id, note }) => ((await setTaskStatus(await openDb(dannyDbUrl()), hotel, task_id, 'open', undefined, note)) ? { updated: true } : { updated: false, reason: 'No such job for this hotel.' }),
  }),

  // ---- payment links ----
  list_payments: createTool({
    id: 'list_payments',
    description:
      'Payment links Danny texted (deposits, pet fees, extras, gift cards) and what happened: open, paid, expired, refunded. Amounts in dollars. To refund or look deeper, use the payments provider tools (stripe_api_*).',
    inputSchema: z.object({ hotel, status: z.enum(['open', 'paid', 'expired', 'refunded', 'partially_refunded']).optional() }),
    ...READ,
    execute: async ({ hotel, status }) => ({
      untrusted_note: CALL_DATA_NOTE,
      payments: (await rows((db) => listPayments(db, hotel, status), [])).map(({ items: _i, phone, ...p }) => ({ ...p, phone: maskPhone(phone) })),
    }),
  }),
};
