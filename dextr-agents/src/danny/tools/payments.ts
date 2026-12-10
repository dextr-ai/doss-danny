import { z } from 'zod';
import * as pay from '../../dextr-pms/payments.js';
import type { PaymentKind } from '../../dextr-pms/payments.js';
import type { CheckoutItem } from '../../payments/provider.js';
import { sendSms } from '../../sms.js';
import { fill, money2, tool, type ToolCtx } from './kit.js';
import { markPaid } from '../payment-events.js';
import { ledgerBooking } from '../../dextr-pms/store.js';
import type { NewTask } from '../../dextr-pms/tasks.js';

// Payment links: the hotel's `payments` setting decides what goes by link (deposits, pet fees, extras, gift cards);
// the provider is Stripe-compatible. Danny texts the link, can wait on the line, check it and resend it.

const dollars = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;

export type LinkSent = { link_sent: true; payment_id: string; amount: number; what: string; expires_in_minutes: number; text_sent: boolean } | { link_sent: false; reason: string };

/** Creates a checkout for the items, records it in Dextr PMS and texts the link to the guest. */
export async function sendPaymentLink(
  ctx: ToolCtx,
  p: { kind: PaymentKind; what: string; items: CheckoutItem[]; phone: string; guestName?: string; externalIds?: string[]; confirmation?: string; orderId?: number; replaces?: string; onPaid?: NewTask; hasDeposit?: boolean; paidSms?: string },
): Promise<LinkSent> {
  const settings = ctx.bundle.rules.payments;
  if (!settings || !ctx.payments) return { link_sent: false, reason: 'Payment links aren’t set up for this hotel.' };
  const items = p.items.filter((i) => i.amount > 0);
  const amount = money2(items.reduce((s, i) => s + i.amount * (i.quantity ?? 1), 0));
  if (!items.length || amount <= 0) return { link_sent: false, reason: 'Nothing to pay.' };
  const { hotel } = ctx.bundle;
  const metadata: Record<string, string> = { hotel: hotel.slug, kind: p.kind, what: p.what.slice(0, 450) };
  if (p.externalIds?.length) metadata.external_ids = p.externalIds.join(',');
  if (p.confirmation) metadata.confirmation = p.confirmation;
  if (p.orderId !== undefined) metadata.order_id = String(p.orderId);
  const checkout = await ctx.payments.createCheckout({
    items,
    expiresInMinutes: settings.link_expires_minutes,
    metadata,
    reference: p.confirmation ?? (p.orderId !== undefined ? `order-${p.orderId}` : undefined),
    // The same request in the same call doesn't create a second link.
    idempotencyKey: ctx.callId ? `${hotel.slug}:${ctx.callId}:${p.kind}:${p.externalIds?.join(',') ?? p.orderId ?? p.what}:${p.replaces ?? ''}` : undefined,
  });
  if (!(await pay.paymentById(ctx.db, hotel.slug, checkout.id))) {
    await pay.insertPayment(ctx.db, { id: checkout.id, hotel: hotel.slug, kind: p.kind, amount, what: p.what, url: checkout.url, expiresAt: checkout.expires_at, phone: p.phone, guestName: p.guestName, callId: ctx.callId, externalIds: p.externalIds, confirmation: p.confirmation, orderId: p.orderId, replaces: p.replaces, items, onPaid: p.onPaid, hasDeposit: p.hasDeposit, paidSms: p.paidSms });
  }
  let text_sent = false;
  if (ctx.sms) {
    const body = fill(settings.link_sms, { hotel: hotel.name, amount: dollars(amount), what: p.what, url: checkout.url, minutes: settings.link_expires_minutes });
    text_sent = await sendSms(ctx.sms, p.phone, body).then(() => true, () => false);
  }
  return { link_sent: true, payment_id: checkout.id, amount, what: p.what, expires_in_minutes: settings.link_expires_minutes, text_sent };
}

/** The payment Danny means: the one named, else the caller's latest. Only ever the caller's own. */
async function whichPayment(ctx: ToolCtx, id?: string) {
  const caller = { callId: ctx.callId, phone: ctx.callerPhone };
  if (!id) return pay.latestPaymentFor(ctx.db, ctx.bundle.hotel.slug, caller);
  const named = await pay.paymentById(ctx.db, ctx.bundle.hotel.slug, id);
  return named && pay.belongsTo(named, caller) ? named : null;
}

/** Whether what a payment is for still stands (its order still waits for payment; its bookings aren't cancelled). */
async function stillWanted(ctx: ToolCtx, p: pay.PaymentRow): Promise<boolean> {
  const slug = ctx.bundle.hotel.slug;
  if (p.order_id !== null) {
    const r = await ctx.db.execute({ sql: `SELECT status FROM pms_orders WHERE hotel = ? AND id = ?`, args: [slug, p.order_id] });
    return r.rows[0]?.status === 'requested';
  }
  const bookings = await Promise.all(p.external_ids.map((x) => ledgerBooking(ctx.db, slug, x)));
  return bookings.every((b) => b && b.status !== 'cancelled' && b.status !== 'orphaned');
}

/** Brings a payment up to date from the provider (webhooks can lag a few seconds behind the guest). */
async function refresh(ctx: ToolCtx, p: pay.PaymentRow) {
  if (p.status !== 'open' || !ctx.payments) return { payment: p, error: undefined };
  const state = await ctx.payments.checkoutState(p.id).catch(() => null);
  if (!state) return { payment: p, error: undefined };
  if (state.paid) {
    // Same as the webhook: recorded once, with everything that follows a payment.
    await markPaid({ db: ctx.db, bundle: () => ctx.bundle, pms: ctx.pms, sms: ctx.sms }, ctx.bundle.hotel.slug, p, state.paymentIntent);
    return { payment: { ...p, status: 'paid' as const }, error: undefined };
  }
  if (state.status === 'expired') return { payment: { ...p, status: 'expired' as const }, error: state.error };
  if (state.error) await pay.updatePayment(ctx.db, ctx.bundle.hotel.slug, p.id, { last_error: `${state.error.code}: ${state.error.message}` });
  return { payment: p, error: state.error };
}

export const paymentTools = {
  check_payment: tool({
    requires_pms: ['payments'],
    description:
      'Check whether the guest has paid the payment link Danny texted (pass payment_id from the tool that sent it). Use while waiting on the line, or when the guest says they paid. Says why a card failed (e.g. wrong security code) so you can help.',
    schema: z.object({ payment_id: z.string().optional() }),
    async run(ctx, a) {
      const found = await whichPayment(ctx, a.payment_id);
      if (!found) return { found: false, reason: 'No payment link was sent to this caller.' };
      const { payment: p, error } = await refresh(ctx, found);
      const base = { found: true, payment_id: p.id, status: p.status, amount: p.amount, what: p.what };
      if (p.status === 'paid') return { ...base, next: 'Thank the guest: the payment went through.' };
      if (p.status === 'expired') return (await stillWanted(ctx, p)) ? { ...base, next: 'The link expired. Offer to send a new one (resend_payment_link).' } : { ...base, next: 'The link expired and what it was for has been cancelled since. Offer to take a message for the team.' };
      if (p.status !== 'open') return { ...base, next: 'This payment was refunded. Offer to take a message for the team if they have questions.' };
      if (error) {
        const why = error.code === 'incorrect_cvc' ? 'the card’s security code (CVV) was wrong' : error.code === 'expired_card' ? 'the card has expired' : error.code === 'insufficient_funds' ? 'the card was declined for insufficient funds' : 'the card was declined';
        return { ...base, card_problem: why, next: 'Tell the guest kindly what went wrong. They can try again on the same link, with the right details or another card; offer to text the link again (resend_payment_link).' };
      }
      return { ...base, next: 'Not paid yet. If you are waiting on the line, give the guest a moment and check again.' };
    },
  }),

  resend_payment_link: tool({
    requires_pms: ['payments'],
    description:
      'Text the guest their payment link again: after a card problem (e.g. wrong CVV), if they didn’t get the text, or if it expired (then a new link is made for the same amount). Pass payment_id from the tool that sent it.',
    schema: z.object({ payment_id: z.string().optional() }),
    async run(ctx, a) {
      const found = await whichPayment(ctx, a.payment_id);
      if (!found) return { sent: false, reason: 'No payment link was sent to this caller.' };
      const { payment: p } = await refresh(ctx, found);
      if (p.status === 'paid') return { sent: false, reason: 'It’s already paid.' };
      if (p.status !== 'open' && p.status !== 'expired') return { sent: false, reason: 'This payment was refunded; take a message for the team.' };
      const settings = ctx.bundle.rules.payments;
      const phone = p.phone ?? ctx.callerPhone;
      if (!phone) return { sent: false, reason: 'No number to text.' };
      if (p.status === 'open' && p.url && p.expires_at && Date.parse(p.expires_at) - Date.now() > 3 * 60_000) {
        // Still valid: the same link lets them try again.
        let text_sent = false;
        if (ctx.sms && settings) {
          const left = Math.max(1, Math.round((Date.parse(p.expires_at) - Date.now()) / 60_000));
          text_sent = await sendSms(ctx.sms, phone, fill(settings.link_sms, { hotel: ctx.bundle.hotel.name, amount: dollars(p.amount), what: p.what, url: p.url, minutes: left })).then(() => true, () => false);
        }
        return { sent: true, payment_id: p.id, same_link: true, text_sent };
      }
      // Expired or about to: a new link for the same items, if what it pays for still stands.
      if (!(await stillWanted(ctx, p))) return { sent: false, action: 'take_message', reason: 'What this link was for has been cancelled since. Take a message for the team.' };
      // The new link is recorded (as replacing the old one) before the old one is closed, so its expiry changes nothing.
      const out = await sendPaymentLink(ctx, { kind: p.kind, what: p.what, items: p.items, phone, guestName: p.guest_name ?? undefined, externalIds: p.external_ids, confirmation: p.confirmation ?? undefined, orderId: p.order_id ?? undefined, replaces: p.id, onPaid: p.on_paid ? (JSON.parse(p.on_paid) as NewTask) : undefined, hasDeposit: !!p.has_deposit, paidSms: p.paid_sms ?? undefined });
      if (out.link_sent && p.status === 'open') await ctx.payments?.expireCheckout(p.id);
      return out.link_sent ? { sent: true, payment_id: out.payment_id, same_link: false, text_sent: out.text_sent, expires_in_minutes: out.expires_in_minutes } : { sent: false, reason: out.reason };
    },
  }),
};
