import type { Client } from '@libsql/client';
import type { CatalogItem } from '../hotelkit/configs/index.js';
import { phoneKey } from '../phone.js';
import type { StockPool } from '../hotelkit/rules.js';

// Dextr PMS: the records ResNexus can't keep for us. The catalog (what's for sale) is config in
// rules.yaml; this is the operational side: orders for extras, charges ResNexus can't hold (pet fees,
// stay discounts), and lookups over the ledger of bookings Dextr made. Owned by Danny's service.

// Units already taken: active orders of the items in the stock pool, per night for per-night items.
const taken = (pool: StockPool) => `SELECT COALESCE(SUM(quantity), 0) FROM pms_orders WHERE hotel = ? AND item_id IN (${pool.ids.map(() => '?').join(',')}) AND status != 'cancelled' AND (? = 'total' OR for_date = ?)`;
const takenArgs = (hotel: string, pool: StockPool, forDate?: string) => [hotel, ...pool.ids, pool.per, forDate ?? null];
/** The item's own stock when no pool is given (callers pass rules.stockPool for event seats sharing a capacity). */
const ownPool = (item: CatalogItem): StockPool => ({ ids: [item.id], capacity: item.inventory, per: item.inventory_per });

/** Units of an item still available (null = unlimited), for a night if the item is stocked per night. */
export async function remaining(db: Client, hotel: string, item: CatalogItem, forDate?: string, pool: StockPool = ownPool(item)): Promise<number | null> {
  if (pool.capacity === null) return null;
  const r = await db.execute({ sql: `SELECT (${taken(pool)}) n`, args: takenArgs(hotel, pool, forDate) });
  return Math.max(0, pool.capacity - Number(r.rows[0].n));
}

export type OrderInput = {
  hotel: string;
  item: CatalogItem;
  quantity: number;
  guestName?: string;
  phone?: string;
  callerPhone?: string;
  callId?: string;
  confirmation?: string;
  forDate?: string;
  notes?: string;
  unitPrice?: number; // what the guest pays each (a chosen gift card amount, or after a promotion); default the item's price
  pool?: StockPool; // what the stock counts against (rules.stockPool); default the item's own inventory
};

/** Records a request for an extra. The stock check and insert are one statement, so two calls can't oversell. */
export async function createOrder(db: Client, o: OrderInput): Promise<{ ok: true; order_id: number; total: number } | { ok: false; reason: string }> {
  if (o.quantity > o.item.max_per_order) return { ok: false, reason: `At most ${o.item.max_per_order} per order.` };
  const pool = o.pool ?? ownPool(o.item);
  if (pool.per === 'night' && !o.forDate) return { ok: false, reason: 'Which night is it for? (for_date)' };
  const unit = o.unitPrice ?? o.item.price;
  const total = Math.round(unit * o.quantity * 100) / 100;
  const res = await db.execute({
    sql: `INSERT INTO pms_orders (hotel, item_id, item_name, kind, quantity, unit_price, total, guest_name, phone, phone_key, call_id, confirmation, for_date, notes)
          SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE ? IS NULL OR ? - (${taken(pool)}) >= ?`,
    args: [
      o.hotel, o.item.id, o.item.name, o.item.kind, o.quantity, unit, total, o.guestName ?? null, o.phone ?? null, phoneKey(o.callerPhone), o.callId ?? null, o.confirmation ?? null, o.forDate ?? null, o.notes ?? null,
      pool.capacity, pool.capacity, ...takenArgs(o.hotel, pool, o.forDate), o.quantity,
    ],
  });
  if (!res.rowsAffected) {
    const left = await remaining(db, o.hotel, o.item, o.forDate, pool);
    return { ok: false, reason: left ? `Only ${left} left.` : 'Sold out.' };
  }
  return { ok: true, order_id: Number(res.lastInsertRowid), total };
}

export const chargeStatement = (c: { hotel: string; externalId: string; confirmation?: string; type: 'pet_fee' | 'stay_discount' | 'promo_discount'; amount: number; notes?: string }) => ({
  sql: `INSERT INTO pms_charges (hotel, external_id, confirmation, type, amount, notes) VALUES (?,?,?,?,?,?)`,
  args: [c.hotel, c.externalId, c.confirmation ?? null, c.type, c.amount, c.notes ?? null],
});
export async function recordCharge(db: Client, c: Parameters<typeof chargeStatement>[0]) {
  await db.execute(chargeStatement(c));
}

const lastWord = (name: string) => name.trim().split(/\s+/).pop()?.toLowerCase() ?? '';

/** How a guest identifies a booking Dextr made (ResNexus can't read reservations back). */
export type BookingLookup = { method: 'caller_id'; callerPhone?: string } | { method: 'last4'; last4: string } | { method: 'confirmation'; confirmation: string };

export type LedgerBooking = {
  external_id: string;
  confirmation: string | null;
  group_id: string | null;
  status: string;
  guest_name: string | null;
  phone: string | null;
  arrival: string;
  departure: string;
  room_type_id: string;
  room: string | null;
  adults: number;
  children: number;
  pets: number;
  total: number | null;
  charges: { type: string; amount: number; status: string }[];
  booked_at: string;
  details: Record<string, unknown>;
};

const BOOKING_COLUMNS = `b.created_at, b.external_id, b.pms_reservation_id, b.group_id, b.status, b.guest_name, b.phone, b.details, b.total_amount,
  (SELECT json_group_array(json_object('type', c.type, 'amount', c.amount, 'status', c.status)) FROM pms_charges c WHERE c.external_id = b.external_id) charges`;

function toBooking(r: Record<string, unknown>): LedgerBooking {
  const d = JSON.parse(String(r.details)) as Record<string, unknown>;
  return {
    external_id: String(r.external_id),
    confirmation: r.pms_reservation_id === null ? null : String(r.pms_reservation_id),
    group_id: (r.group_id as string | null) ?? null,
    status: String(r.status),
    guest_name: (r.guest_name as string | null) ?? null,
    phone: (r.phone as string | null) ?? null,
    arrival: String(d.arrival),
    departure: String(d.departure),
    room_type_id: String(d.room_type_id),
    room: (d.room_name as string | undefined) ?? null,
    adults: Number(d.adults ?? 0),
    children: Number(d.children ?? 0),
    pets: Number(d.pets ?? 0),
    total: r.total_amount === null ? null : Number(r.total_amount),
    charges: JSON.parse(String(r.charges ?? '[]')),
    booked_at: String(r.created_at),
    details: d,
  };
}

/**
 * Bookings Dextr made for this hotel, found by the caller's own number (on the booking or the call that made
 * it), the last 4 digits of the number on the booking, or the confirmation number; narrowed by last name and
 * arrival date when given. Newest first, at most 5.
 */
export async function findBookings(db: Client, hotel: string, lookup: BookingLookup, verify: { lastName?: string; arrival?: string } = {}): Promise<LedgerBooking[]> {
  let where: string;
  let args: (string | null)[];
  if (lookup.method === 'caller_id') {
    const key = phoneKey(lookup.callerPhone);
    if (!key) return [];
    [where, args] = ['(b.phone_key = ? OR b.guest_phone_key = ?)', [key, key]];
  } else if (lookup.method === 'last4') {
    if (!/^\d{4}$/.test(lookup.last4)) return [];
    [where, args] = ["(b.guest_phone_key LIKE '%' || ? OR b.phone_key LIKE '%' || ?)", [lookup.last4, lookup.last4]];
  } else {
    if (!lookup.confirmation.trim()) return [];
    [where, args] = ['b.pms_reservation_id = ?', [lookup.confirmation.trim()]];
  }
  const rows = await db.execute({
    sql: `SELECT ${BOOKING_COLUMNS} FROM bookings b WHERE b.hotel = ? AND ${where} ORDER BY datetime(b.created_at) DESC LIMIT 20`,
    args: [hotel, ...args],
  });
  return rows.rows
    .map((r) => toBooking(r as Record<string, unknown>))
    .filter((b) => !verify.lastName || lastWord(b.guest_name ?? '') === lastWord(verify.lastName))
    .filter((b) => !verify.arrival || b.arrival === verify.arrival)
    .slice(0, 5);
}

/** One ledger booking by external id (any case). */
export async function ledgerBooking(db: Client, hotel: string, externalId: string): Promise<LedgerBooking | null> {
  const r = await db.execute({ sql: `SELECT ${BOOKING_COLUMNS} FROM bookings b WHERE b.hotel = ? AND upper(b.external_id) = upper(?)`, args: [hotel, externalId] });
  return r.rows[0] ? toBooking(r.rows[0] as Record<string, unknown>) : null;
}

/** The statement that records a booking Dextr made in the ledger. */
export function bookingStatement(b: {
  hotel: string;
  callId?: string;
  externalId: string;
  confirmation: string;
  guestName: string;
  phone: string;
  details: Record<string, unknown>;
  callerPhone?: string;
  total: number;
  groupId?: string;
  status?: 'booked' | 'orphaned'; // orphaned: a room of a failed booking that couldn't be undone, for staff to cancel
}) {
  return {
    // phone_key is the caller ID of the call that booked (history can't be planted on someone else's number);
    // guest_phone_key is the number the guest gave, for last-4 lookups.
    sql: 'INSERT INTO bookings (hotel, call_id, external_id, pms_reservation_id, guest_name, phone, details, phone_key, guest_phone_key, total_amount, group_id, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    args: [b.hotel, b.callId ?? null, b.externalId, b.confirmation, b.guestName, b.phone, JSON.stringify(b.details), phoneKey(b.callerPhone), phoneKey(b.phone), b.total, b.groupId ?? null, b.status ?? 'booked'],
  };
}

/** The ledger row for a booking Dextr made, by external id (any case). */
export async function bookingByExternalId(db: Client, hotel: string, externalId: string) {
  const r = await db.execute({ sql: `SELECT external_id, pms_reservation_id, guest_name, phone, details, status FROM bookings WHERE hotel = ? AND upper(external_id) = upper(?)`, args: [hotel, externalId] });
  const b = r.rows[0];
  if (!b) return null;
  return {
    external_id: String(b.external_id),
    confirmation: b.pms_reservation_id === null ? null : String(b.pms_reservation_id),
    guest_name: b.guest_name === null ? null : String(b.guest_name),
    phone: b.phone === null ? null : String(b.phone),
    status: String(b.status),
    details: JSON.parse(String(b.details)) as Record<string, unknown>,
  };
}

/** Keeps the ledger in step after a reservation is changed or cancelled in the PMS. */
export async function updateBookingInLedger(
  db: Client,
  hotel: string,
  externalId: string,
  change: { status: 'modified' | 'cancelled'; details?: Record<string, unknown>; total?: number; confirmation?: string; charges?: { type: 'pet_fee' | 'stay_discount' | 'promo_discount'; amount: number; notes?: string }[] },
) {
  // Charges still to collect were for the old stay: a cancelled booking owes none; a changed one gets the
  // recalculated charges when given, otherwise they're flagged for staff to recheck.
  // What was already collected for each charge counts towards the new amount, so nothing is charged twice.
  const collected = new Map<string, number>();
  if (change.status === 'modified' && change.charges) {
    const r = await db.execute({ sql: `SELECT type, SUM(amount) AS paid FROM pms_charges WHERE hotel = ? AND upper(external_id) = upper(?) AND status = 'collected' GROUP BY type`, args: [hotel, externalId] });
    for (const row of r.rows) collected.set(String(row.type), Number(row.paid));
  }
  const charges = change.status === 'modified' ? change.charges?.map((c) => ({ ...c, amount: Math.round((c.amount - (collected.get(c.type) ?? 0)) * 100) / 100, notes: collected.has(c.type) ? `${c.notes ?? ''} (less ${collected.get(c.type)} already collected)`.trim() : c.notes })) : undefined;
  await db.batch(
    [
      {
        sql: `UPDATE bookings SET status = ?, details = COALESCE(?, details), total_amount = COALESCE(?, total_amount) WHERE hotel = ? AND upper(external_id) = upper(?)`,
        args: [change.status, change.details ? JSON.stringify(change.details) : null, change.total ?? null, hotel, externalId],
      },
      {
        sql: `UPDATE pms_charges SET status = ?, notes = COALESCE(notes, '') || ? WHERE hotel = ? AND upper(external_id) = upper(?) AND status = 'to_collect'`,
        args: change.status === 'cancelled' ? ['waived', ' [booking cancelled]', hotel, externalId] : charges ? ['replaced', ' [stay changed: recalculated]', hotel, externalId] : ['to_collect', ' [stay changed: recheck amount]', hotel, externalId],
      },
      ...(charges ?? []).filter((c) => c.amount).map((c) => chargeStatement({ hotel, externalId, confirmation: change.confirmation, ...c })),
    ],
    'write',
  );
}

export async function listOrders(db: Client, hotel: string, status?: string) {
  const r = await db.execute({
    sql: `SELECT id, created_at, item_id, item_name, kind, quantity, total, status, guest_name, confirmation, for_date, notes FROM pms_orders
          WHERE hotel = ? AND (? IS NULL OR status = ?) ORDER BY id DESC LIMIT 200`,
    args: [hotel, status ?? null, status ?? null],
  });
  return r.rows;
}
