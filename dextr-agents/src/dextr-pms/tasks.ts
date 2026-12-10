import type { Client, InStatement } from '@libsql/client';
import type { Rules, TaskType } from '../hotelkit/configs/index.js';

// Jobs for the hotel team: what ResNexus can't take through its API, so someone does it in ResNexus by hand.
// Which kinds create a job, and the wording, come from the hotel's `staff_tasks` setting.

export type TaskValues = {
  booking?: string; // "reservation #145630", or who it's for when there's no booking
  confirmation?: string;
  amount?: number;
  pets?: number;
  nights?: number;
  percent?: number;
  item?: string;
  quantity?: number;
  guest?: string;
  phone?: string;
  outcome?: string;
};
export type NewTask = { hotel: string; type: TaskType; values: TaskValues; externalId?: string; orderId?: number; paymentId?: string; details?: Record<string, unknown> };

const money = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
const fill = (template: string, v: TaskValues) =>
  template.replace(/\{(\w+)\}/g, (m, k: keyof TaskValues) => {
    const x = v[k];
    if (x === undefined || x === '') return k === 'booking' ? 'the booking' : m;
    return k === 'amount' ? money(Number(x)) : String(x);
  });

/** The insert for a job, or null if the hotel doesn't want this kind of job. */
export function taskStatement(rules: Rules, t: NewTask): InStatement | null {
  const setting = rules.staff_tasks[t.type];
  if (!setting.create) return null;
  const values = { ...t.values, booking: t.values.booking ?? (t.values.confirmation ? `reservation #${t.values.confirmation}` : undefined) };
  return {
    sql: `INSERT INTO pms_tasks (hotel, type, title, external_id, confirmation, order_id, payment_id, amount, details) VALUES (?,?,?,?,?,?,?,?,?)`,
    args: [t.hotel, t.type, fill(setting.text, values), t.externalId ?? null, values.confirmation ?? null, t.orderId ?? null, t.paymentId ?? null, t.values.amount ?? null, JSON.stringify({ ...values, ...t.details })],
  };
}

export async function createTask(db: Client, rules: Rules, t: NewTask): Promise<number | null> {
  const st = taskStatement(rules, t);
  if (!st) return null;
  return Number((await db.execute(st)).lastInsertRowid);
}

/** Cancels a booking's open jobs (of some kinds): the booking was cancelled or its amounts were recalculated. */
export const cancelOpenTasksStatement = (hotel: string, externalId: string, types: TaskType[], note: string): InStatement => ({
  sql: `UPDATE pms_tasks SET status = 'cancelled', note = ? WHERE hotel = ? AND upper(external_id) = upper(?) AND status = 'open' AND type IN (${types.map(() => '?').join(',')})`,
  args: [note, hotel, externalId, ...types],
});

/** Jobs of some kinds already done for a booking (so a change needs "update what you added", not "add"). */
export async function doneTaskTypes(db: Client, hotel: string, externalId: string): Promise<Set<string>> {
  const r = await db.execute({ sql: `SELECT DISTINCT type FROM pms_tasks WHERE hotel = ? AND upper(external_id) = upper(?) AND status = 'done'`, args: [hotel, externalId] });
  return new Set(r.rows.map((x) => String(x.type)));
}

export type Task = { id: number; created_at: string; type: string; status: string; title: string; confirmation: string | null; order_id: number | null; payment_id: string | null; amount: number | null; done_at: string | null; done_by: string | null; note: string | null };

export async function listTasks(db: Client, hotel: string, f: { status?: 'open' | 'done' | 'cancelled'; type?: string; limit?: number } = {}): Promise<Task[]> {
  const r = await db.execute({
    sql: `SELECT id, created_at, type, status, title, confirmation, order_id, payment_id, amount, done_at, done_by, note FROM pms_tasks
          WHERE hotel = ? AND (? IS NULL OR status = ?) AND (? IS NULL OR type = ?) ORDER BY id DESC LIMIT ?`,
    args: [hotel, f.status ?? null, f.status ?? null, f.type ?? null, f.type ?? null, f.limit ?? 100],
  });
  return r.rows as unknown as Task[];
}

/** Marks a job done (or reopens it). */
export async function setTaskStatus(db: Client, hotel: string, id: number, status: 'open' | 'done', by?: string, note?: string) {
  const r = await db.execute({
    sql: `UPDATE pms_tasks SET status = ?, done_at = CASE WHEN ? = 'done' THEN datetime('now') ELSE NULL END, done_by = CASE WHEN ? = 'done' THEN ? ELSE NULL END, note = COALESCE(?, note)
          WHERE hotel = ? AND id = ? AND status <> 'cancelled'`,
    args: [status, status, status, by ?? null, note ?? null, hotel, id],
  });
  return r.rowsAffected > 0;
}

/** Adds a line to the jobs linked to an order, or to a booking's jobs of some kinds (e.g. "Paid online: $50"). */
export const noteOnTasksStatement = (hotel: string, link: { orderId?: number; externalIds?: string[]; types?: TaskType[] }, line: string): InStatement => {
  const ext = link.externalIds ?? [];
  const types = link.types ?? [];
  const byBooking = ext.length ? `(upper(external_id) IN (${ext.map(() => 'upper(?)').join(',')})${types.length ? ` AND type IN (${types.map(() => '?').join(',')})` : ''})` : '0';
  return {
    sql: `UPDATE pms_tasks SET title = title || ' ' || ? WHERE hotel = ? AND status <> 'cancelled' AND ((? IS NOT NULL AND order_id = ?) OR ${byBooking})`,
    args: [line, hotel, link.orderId ?? null, link.orderId ?? null, ...ext, ...(ext.length ? types : [])],
  };
};

/** Cancels an order's open jobs (it was cancelled or never paid). */
export const cancelOrderTasksStatement = (hotel: string, orderId: number, note: string): InStatement => ({
  sql: `UPDATE pms_tasks SET status = 'cancelled', note = ? WHERE hotel = ? AND order_id = ? AND status = 'open'`,
  args: [note, hotel, orderId],
});
