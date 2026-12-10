import type { Client } from '@libsql/client';
import { phoneKey } from '../phone.js';
import type { CheckoutItem } from '../payments/provider.js';

// Payment links Dextr sent (one row per checkout) and what happened to them. The provider's webhooks and
// Danny's check_payment keep the status current; DOSS reads it through the dextr MCP server.

export type PaymentKind = 'booking' | 'extra' | 'gift_card';
export type PaymentRow = {
  id: string;
  hotel: string;
  created_at: string;
  kind: PaymentKind;
  status: 'open' | 'paid' | 'expired' | 'refunded' | 'partially_refunded';
  amount: number;
  what: string;
  url: string | null;
  expires_at: string | null;
  phone: string | null;
  guest_name: string | null;
  call_id: string | null;
  external_ids: string[];
  confirmation: string | null;
  order_id: number | null;
  replaces: string | null;
  items: CheckoutItem[];
  payment_intent: string | null;
  last_error: string | null;
  refunded: number;
  paid_at: string | null;
  on_paid: string | null; // JSON of the team job to create once paid
  has_deposit: number;
  paid_sms: string | null; // text for the guest once paid (e.g. the booking confirmation)
};

const row = (r: Record<string, unknown>): PaymentRow => ({
  ...(r as unknown as PaymentRow),
  amount: Number(r.amount),
  refunded: Number(r.refunded ?? 0),
  order_id: r.order_id === null ? null : Number(r.order_id),
  external_ids: JSON.parse(String(r.external_ids ?? '[]')),
  items: JSON.parse(String(r.items ?? '[]')),
});

export async function insertPayment(db: Client, p: { id: string; hotel: string; kind: PaymentKind; amount: number; what: string; url: string; expiresAt: string; phone?: string; guestName?: string; callId?: string; externalIds?: string[]; confirmation?: string; orderId?: number; replaces?: string; items: CheckoutItem[]; onPaid?: unknown; hasDeposit?: boolean; paidSms?: string }) {
  await db.execute({
    sql: `INSERT INTO pms_payments (id, hotel, kind, amount, what, url, expires_at, phone, phone_key, guest_name, call_id, external_ids, confirmation, order_id, replaces, items, on_paid, has_deposit, paid_sms) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    args: [p.id, p.hotel, p.kind, p.amount, p.what, p.url, p.expiresAt, p.phone ?? null, phoneKey(p.phone), p.guestName ?? null, p.callId ?? null, JSON.stringify(p.externalIds ?? []), p.confirmation ?? null, p.orderId ?? null, p.replaces ?? null, JSON.stringify(p.items), p.onPaid ? JSON.stringify(p.onPaid) : null, p.hasDeposit ? 1 : 0, p.paidSms ?? null],
  });
}

export async function paymentById(db: Client, hotel: string, id: string): Promise<PaymentRow | null> {
  const r = await db.execute({ sql: 'SELECT * FROM pms_payments WHERE hotel = ? AND id = ?', args: [hotel, id] });
  return r.rows[0] ? row(r.rows[0] as Record<string, unknown>) : null;
}
export async function paymentByIntent(db: Client, hotel: string, paymentIntent: string): Promise<PaymentRow | null> {
  const r = await db.execute({ sql: 'SELECT * FROM pms_payments WHERE hotel = ? AND payment_intent = ?', args: [hotel, paymentIntent] });
  return r.rows[0] ? row(r.rows[0] as Record<string, unknown>) : null;
}

/** The caller's most recent payment link: one sent during this call, or one texted to the number calling. */
export async function latestPaymentFor(db: Client, hotel: string, caller: { callId?: string; phone?: string }): Promise<PaymentRow | null> {
  const key = phoneKey(caller.phone);
  if (!caller.callId && !key) return null;
  const r = await db.execute({
    sql: `SELECT * FROM pms_payments WHERE hotel = ? AND ((? IS NOT NULL AND call_id = ?) OR (? IS NOT NULL AND phone_key = ?)) ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    args: [hotel, caller.callId ?? null, caller.callId ?? null, key ?? null, key ?? null],
  });
  return r.rows[0] ? row(r.rows[0] as Record<string, unknown>) : null;
}

/** Whether this caller may see or resend a payment: it was sent during this call, or texted to their number. */
export const belongsTo = (p: PaymentRow, caller: { callId?: string; phone?: string }) =>
  (!!caller.callId && p.call_id === caller.callId) || (!!phoneKey(caller.phone) && phoneKey(p.phone ?? undefined) === phoneKey(caller.phone));

/** Whether a newer link replaced this one (its expiry then means nothing). */
export async function isReplaced(db: Client, hotel: string, id: string): Promise<boolean> {
  const r = await db.execute({ sql: 'SELECT 1 FROM pms_payments WHERE hotel = ? AND replaces = ? LIMIT 1', args: [hotel, id] });
  return r.rows.length > 0;
}

export async function updatePayment(db: Client, hotel: string, id: string, patch: Partial<Pick<PaymentRow, 'status' | 'payment_intent' | 'last_error' | 'refunded' | 'paid_at'>>) {
  const keys = Object.keys(patch) as (keyof typeof patch)[];
  if (!keys.length) return;
  await db.execute({ sql: `UPDATE pms_payments SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE hotel = ? AND id = ?`, args: [...keys.map((k) => patch[k] ?? null), hotel, id] });
}

/** Marks a link paid, once: true only for the call that made the change (webhook or check_payment, whichever is first). */
export async function claimPaid(db: Client, hotel: string, id: string, paymentIntent?: string | null): Promise<boolean> {
  const r = await db.execute({
    sql: `UPDATE pms_payments SET status = 'paid', paid_at = datetime('now'), payment_intent = COALESCE(?, payment_intent) WHERE hotel = ? AND id = ? AND status = 'open'`,
    args: [paymentIntent ?? null, hotel, id],
  });
  return r.rowsAffected === 1;
}

export async function listPayments(db: Client, hotel: string, status?: string, limit = 100): Promise<PaymentRow[]> {
  const r = await db.execute({ sql: 'SELECT * FROM pms_payments WHERE hotel = ? AND (? IS NULL OR status = ?) ORDER BY created_at DESC, rowid DESC LIMIT ?', args: [hotel, status ?? null, status ?? null, limit] });
  return r.rows.map((x) => row(x as Record<string, unknown>));
}
