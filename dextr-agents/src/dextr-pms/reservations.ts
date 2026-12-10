import type { Client } from '@libsql/client';
import * as rn from '../pms/resnexus.js';
import type { HotelBundle } from '../hotelkit/schema.js';
import * as R from '../hotelkit/rules.js';
import { updateBookingInLedger, type LedgerBooking } from './store.js';
import { cancelOpenTasksStatement, cancelOrderTasksStatement, createTask, doneTaskTypes, taskStatement } from './tasks.js';

// Changing and cancelling a booking Dextr made, in ResNexus and in the ledger together. Shared by Danny's tools
// and DOSS's MCP tools so both behave the same. Callers check who may do it (lookup rules, write_enabled).

export type StayChange = { room_type_id?: string; arrival?: string; departure?: string; adults?: number; children?: number };
export type ChangeResult =
  | { ok: true; confirmation: string; room_total: number; stay: Required<StayChange>; pet_fee?: number; discount?: number }
  | { ok: false; reason: string; code: 'cancelled' | 'unavailable' | 'not_allowed' | 'error' };

const money = (n: number) => Math.round(n * 100) / 100;

/** Moves a booking to new dates, room type or party (re-quoted), with its pet fee and stay discount recalculated. */
export async function modifyBooking(creds: rn.ResNexusCreds, db: Client, b: HotelBundle, booking: LedgerBooking, change: StayChange, today = R.todayIn(b.hotel.timezone)): Promise<ChangeResult> {
  if (booking.status === 'cancelled') return { ok: false, code: 'cancelled', reason: 'That booking is cancelled.' };
  const stay = {
    room_type_id: change.room_type_id ?? booking.room_type_id,
    arrival: change.arrival ?? booking.arrival,
    departure: change.departure ?? booking.departure,
    adults: change.adults ?? booking.adults,
    children: change.children ?? booking.children,
  };
  // The booking's pets must be allowed in the (new) room.
  const pets = Number(booking.pets ?? 0);
  const petPolicy = R.petPolicyFor(b.rules, stay.room_type_id);
  const petProblem = R.petProblem(petPolicy, pets);
  if (petProblem) return { ok: false, code: 'not_allowed', reason: `Not possible: ${petProblem}.` };
  const quote = await rn.getQuote(creds, b.hotel.pms.business_id, stay.room_type_id, stay.arrival, stay.departure, stay.adults, stay.children).catch(() => null);
  if (!quote || quote.available !== 'Y') return { ok: false, code: 'unavailable', reason: 'That room isn’t available for the new dates or party.' };
  const d = booking.details as Record<string, string | undefined>;
  await rn.modifyReservation(
    creds,
    {
      business_id: b.hotel.pms.business_id,
      external_id: booking.external_id,
      unit_group_id: stay.room_type_id,
      check_in: stay.arrival,
      check_out: stay.departure,
      num_adults: stay.adults,
      num_children: stay.children,
      customer: { first_name: String(d.first_name ?? ''), last_name: String(d.last_name ?? ''), phone_number: String(d.phone ?? booking.phone ?? ''), email: d.email },
    },
    quote,
  );
  const nights = R.nightsBetween(stay.arrival, stay.departure);
  const petFee = R.petFee(petPolicy, pets, nights);
  // Discounts for the new stay: length of stay, and the promotion code the guest booked with (if it still qualifies).
  const code = typeof booking.details.promo_code === 'string' ? booking.details.promo_code : undefined;
  const disc = R.roomDiscount(b.rules, { today, arrival: stay.arrival, unitGroupId: stay.room_type_id, nights, code, rate: quote.base_rate });
  const discountPct = disc.stayPct;
  const discount = money(disc.stay + disc.promoAmount);
  const promoName = disc.promo ? (disc.promo.code ? `${disc.promo.name} (${disc.promo.code})` : disc.promo.name) : undefined;
  const room_total = money(quote.base_rate + quote.taxes + quote.fees - discount + petFee);
  await updateBookingInLedger(db, b.hotel.slug, booking.external_id, {
    status: 'modified',
    details: { ...booking.details, ...stay, room_name: b.hotel.rooms[stay.room_type_id] ?? booking.room },
    total: room_total,
    confirmation: booking.confirmation ?? undefined,
    charges: [
      { type: 'pet_fee', amount: petFee, notes: `${pets} pet(s)` },
      { type: 'stay_discount', amount: -disc.stay, notes: `${discountPct}% for ${nights} nights` },
      { type: 'promo_discount', amount: -disc.promoAmount, notes: promoName ? `${promoName} ${disc.promo!.percent}%` : 'no promotion' },
    ],
  });
  // The team's jobs for this booking follow the new amounts: open ones are replaced; if they already did one, the
  // new job says to change what they added.
  const done = await doneTaskTypes(db, b.hotel.slug, booking.external_id);
  const conf = booking.confirmation ?? booking.external_id;
  const booked = (type: string) => (done.has(type) ? `reservation #${conf} (booking changed: replace the amount added before)` : `reservation #${conf}`);
  const guest = booking.guest_name ?? undefined;
  await db.batch(
    [
      cancelOpenTasksStatement(b.hotel.slug, booking.external_id, ['pet_fee', 'stay_discount', 'promo_discount'], 'Booking changed: replaced by a new job.'),
      petFee || done.has('pet_fee') ? taskStatement(b.rules, { hotel: b.hotel.slug, type: 'pet_fee', externalId: booking.external_id, values: { booking: booked('pet_fee'), confirmation: conf, amount: petFee, pets, nights, guest } }) : null,
      disc.stay || done.has('stay_discount') ? taskStatement(b.rules, { hotel: b.hotel.slug, type: 'stay_discount', externalId: booking.external_id, values: { booking: booked('stay_discount'), confirmation: conf, amount: disc.stay, percent: discountPct, nights, guest } }) : null,
      disc.promoAmount || done.has('promo_discount') ? taskStatement(b.rules, { hotel: b.hotel.slug, type: 'promo_discount', externalId: booking.external_id, values: { booking: booked('promo_discount'), confirmation: conf, amount: disc.promoAmount, percent: disc.promo?.percent ?? 0, item: promoName ?? 'promotion', nights, guest } }) : null,
    ].filter((x) => x !== null),
    'write',
  );
  return { ok: true, confirmation: conf, room_total, stay, pet_fee: petFee || undefined, discount: discount || undefined };
}

/** Cancels a booking in ResNexus and marks it (and its Dextr charges) cancelled in the ledger. */
export async function cancelBooking(creds: rn.ResNexusCreds, db: Client, b: HotelBundle, booking: LedgerBooking, reason?: string): Promise<{ ok: true } | { ok: false; reason: string; code: 'cancelled' | 'error' }> {
  if (booking.status === 'cancelled') return { ok: false, code: 'cancelled', reason: 'That booking is already cancelled.' };
  await rn.cancelReservation(creds, b.hotel.pms.business_id, booking.external_id);
  await updateBookingInLedger(db, b.hotel.slug, booking.external_id, { status: 'cancelled', details: reason ? { ...booking.details, cancel_reason: reason } : undefined });
  await db.execute(cancelOpenTasksStatement(b.hotel.slug, booking.external_id, ['pet_fee', 'stay_discount', 'promo_discount', 'add_on', 'unpaid_deposit'], 'Booking cancelled.'));
  // Money paid online for this booking (deposit, pet fee): the team refunds what the cancellation terms give back.
  const paid = await db.execute({
    sql: `SELECT amount, refunded, what FROM pms_payments WHERE hotel = ? AND status IN ('paid', 'partially_refunded') AND kind = 'booking' AND EXISTS (SELECT 1 FROM json_each(external_ids) WHERE upper(value) = upper(?))`,
    args: [b.hotel.slug, booking.external_id],
  });
  for (const p of paid.rows) {
    await createTask(db, b.rules, { hotel: b.hotel.slug, type: 'follow_up', externalId: booking.external_id, values: { outcome: `Booking #${booking.confirmation ?? booking.external_id} was cancelled; $${Number(p.amount) - Number(p.refunded)} was paid online for ${p.what}: refund what the cancellation terms give back.` } });
  }
  // Extras ordered for this booking: unpaid ones are cancelled (freeing their stock); paid ones need the team.
  if (booking.confirmation) {
    const slug = b.hotel.slug;
    const orders = await db.execute({ sql: `SELECT id, item_name, status, total FROM pms_orders WHERE hotel = ? AND confirmation = ? AND status IN ('requested', 'paid', 'confirmed')`, args: [slug, booking.confirmation] });
    for (const o of orders.rows) {
      if (o.status === 'requested') {
        await db.batch([{ sql: `UPDATE pms_orders SET status = 'cancelled' WHERE hotel = ? AND id = ? AND status = 'requested'`, args: [slug, o.id] }, cancelOrderTasksStatement(slug, Number(o.id), 'Booking cancelled.')], 'write');
      } else {
        await createTask(db, b.rules, { hotel: slug, type: 'follow_up', orderId: Number(o.id), externalId: booking.external_id, values: { outcome: `Booking #${booking.confirmation} was cancelled, but ${o.item_name} (${o.status}, $${Number(o.total)}) was ordered for it: refund it or keep it for the guest.` } });
      }
    }
  }
  return { ok: true };
}
