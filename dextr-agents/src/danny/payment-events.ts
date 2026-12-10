import type { Client } from '@libsql/client';
import type Stripe from 'stripe';
import * as pay from '../dextr-pms/payments.js';
import { cancelBooking } from '../dextr-pms/reservations.js';
import { ledgerBooking } from '../dextr-pms/store.js';
import { cancelOrderTasksStatement, createTask, noteOnTasksStatement, type NewTask } from '../dextr-pms/tasks.js';
import type { HotelBundle } from '../hotelkit/schema.js';
import type { ResNexusCreds } from '../pms/resnexus.js';
import { sendSms, type SmsCreds } from '../sms.js';
import { fill } from './tools/kit.js';

// What a payment provider's webhook means for Dextr: a link paid, expired unpaid, or refunded. Each event is
// matched to a payment Dextr sent (by its checkout id); anything else is ignored. Every step is safe to replay.

export type EventDeps = { db: Client; bundle: (slug: string) => HotelBundle; pms: ResNexusCreds; sms: SmsCreds | null };

const dollars = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;

/**
 * Records a payment as paid and does what follows, exactly once whichever reports it first (the webhook, or
 * Danny's check_payment while the guest is on the line): the order or booking side, the team's jobs, the receipt.
 */
export async function markPaid(deps: EventDeps, slug: string, p: pay.PaymentRow, paymentIntent?: string | null): Promise<boolean> {
  const { db } = deps;
  if (!(await pay.claimPaid(db, slug, p.id, paymentIntent))) {
    // Already recorded (e.g. by check_payment): just make sure we know the payment intent, for refunds.
    if (paymentIntent) await db.execute({ sql: `UPDATE pms_payments SET payment_intent = COALESCE(payment_intent, ?) WHERE hotel = ? AND id = ?`, args: [paymentIntent, slug, p.id] });
    return false;
  }
  const b = deps.bundle(slug);
  const paid = `Paid online: ${dollars(p.amount)}.`;
  const followUp = (outcome: string) => createTask(db, b.rules, { hotel: slug, type: 'follow_up', paymentId: p.id, externalId: p.external_ids[0], orderId: p.order_id ?? undefined, values: { outcome, amount: p.amount, guest: p.guest_name ?? undefined, phone: p.phone ?? undefined } });

  if (p.order_id !== null) {
    const moved = await db.execute({ sql: `UPDATE pms_orders SET status = 'paid' WHERE hotel = ? AND id = ? AND status = 'requested'`, args: [slug, p.order_id] });
    if (!moved.rowsAffected) {
      // Paid for an order that was cancelled meanwhile (link expired, booking cancelled, staff cancelled it).
      await followUp(`${p.guest_name ?? 'A guest'} paid ${dollars(p.amount)} for ${p.what}, but that order had been cancelled: refund the payment or reinstate the order.`);
    } else if (p.on_paid) {
      // The job to add the extra or issue the gift card in ResNexus exists only once it's paid.
      const job = JSON.parse(p.on_paid) as NewTask;
      const id = await createTask(db, b.rules, job);
      if (id) await db.execute({ sql: `UPDATE pms_tasks SET title = title || ' ' || ? WHERE id = ?`, args: [paid, id] });
    } else {
      await db.execute(noteOnTasksStatement(slug, { orderId: p.order_id }, paid));
    }
  } else if (p.external_ids.length) {
    const bookings = await Promise.all(p.external_ids.map((x) => ledgerBooking(db, slug, x)));
    if (bookings.some((x) => !x || x.status === 'cancelled')) {
      await followUp(`${p.guest_name ?? 'A guest'} paid ${dollars(p.amount)} for ${p.what}, but the booking had been cancelled: refund the payment or rebook.`);
    } else if (p.items.some((i) => i.name.startsWith('Pet fee'))) {
      // The pet fee is paid: Dextr PMS no longer has it to collect; the team records it in ResNexus.
      await db.batch(
        [
          { sql: `UPDATE pms_charges SET status = 'collected', notes = COALESCE(notes, '') || ' [paid online]' WHERE hotel = ? AND upper(external_id) IN (${p.external_ids.map(() => 'upper(?)').join(',')}) AND type = 'pet_fee' AND status = 'to_collect'`, args: [slug, ...p.external_ids] },
          noteOnTasksStatement(slug, { externalIds: p.external_ids, types: ['pet_fee'] }, 'Pet fee paid online: record it as paid.'),
        ],
        'write',
      );
    }
  }
  const settings = b.rules.payments;
  if (deps.sms && settings && p.phone) {
    // A booking held for its deposit gets its confirmation now, with the receipt, in one text.
    const receipt = fill(settings.paid_sms, { hotel: b.hotel.name, amount: dollars(p.amount), what: p.what });
    const body = p.paid_sms ? `${p.paid_sms} We received your payment of ${dollars(p.amount)}.` : receipt;
    await sendSms(deps.sms, p.phone, body).catch(() => undefined);
  }
  return true;
}

export async function handlePaymentEvent(deps: EventDeps, event: Stripe.Event): Promise<string> {
  const obj = event.data.object as { id: string; metadata?: Record<string, string> | null; payment_intent?: string | null; amount_refunded?: number };
  const slug = obj.metadata?.hotel;
  if (!slug) return 'ignored: not a Dextr payment';
  const { db } = deps;

  if (event.type === 'checkout.session.completed') {
    const p = await pay.paymentById(db, slug, obj.id);
    if (!p) return 'ignored: unknown checkout';
    return (await markPaid(deps, slug, p, obj.payment_intent)) ? 'paid' : 'already recorded';
  }

  if (event.type === 'checkout.session.expired') {
    const p = await pay.paymentById(db, slug, obj.id);
    if (!p || p.status !== 'open') return 'ignored';
    await pay.updatePayment(db, slug, p.id, { status: 'expired' });
    if (await pay.isReplaced(db, slug, p.id)) return 'expired (a newer link replaced it)';
    const b = deps.bundle(slug);
    if (p.order_id !== null) {
      // Only an order still waiting for payment is cancelled; one staff already confirmed keeps its jobs.
      const r = await db.execute({ sql: `UPDATE pms_orders SET status = 'cancelled' WHERE hotel = ? AND id = ? AND status = 'requested'`, args: [slug, p.order_id] });
      if (r.rowsAffected) await db.execute(cancelOrderTasksStatement(slug, p.order_id, 'Not paid: the payment link expired.'));
      return r.rowsAffected ? 'expired: order cancelled' : 'expired: order kept (no longer waiting for payment)';
    }
    if (!p.has_deposit) {
      // A link for the pet fee alone: the booking stands; the fee is collected at the property instead.
      await createTask(db, b.rules, { hotel: slug, type: 'follow_up', externalId: p.external_ids[0], paymentId: p.id, values: { outcome: `The ${dollars(p.amount)} link for ${p.what} expired unpaid: collect it at the property.` } });
      return 'expired: pet fee to collect at the property';
    }
    // A booking whose deposit wasn't paid: keep it or cancel it, per the hotel's setting; the team gets a job either way.
    const cancel = b.rules.payments?.unpaid_deposit === 'cancel';
    let outcome = 'the booking is kept; call the guest to arrange payment';
    if (cancel) {
      const results = [];
      for (const ext of p.external_ids) {
        const booking = await ledgerBooking(db, slug, ext);
        if (booking && booking.status !== 'cancelled') results.push(await cancelBooking(deps.pms, db, b, booking, 'Deposit not paid in time').then((r) => r.ok, () => false));
      }
      outcome = results.every(Boolean) ? 'the booking was cancelled' : 'cancelling it failed: cancel it in ResNexus';
    }
    await createTask(db, b.rules, { hotel: slug, type: 'unpaid_deposit', externalId: p.external_ids[0], paymentId: p.id, values: { confirmation: p.confirmation ?? undefined, amount: p.amount, outcome, guest: p.guest_name ?? undefined, phone: p.phone ?? undefined } });
    return cancel ? 'expired: booking cancelled' : 'expired: booking kept, job created';
  }

  if (event.type === 'charge.refunded') {
    if (!obj.payment_intent) return 'ignored';
    const p = await pay.paymentByIntent(db, slug, obj.payment_intent);
    if (!p) return 'ignored: unknown payment';
    const refunded = (obj.amount_refunded ?? 0) / 100;
    await pay.updatePayment(db, slug, p.id, { refunded, status: refunded >= p.amount ? 'refunded' : 'partially_refunded' });
    await db.execute(noteOnTasksStatement(slug, p.order_id !== null ? { orderId: p.order_id } : { externalIds: p.external_ids }, `Refunded ${dollars(refunded)}.`));
    return 'refunded';
  }
  return `ignored: ${event.type}`;
}
