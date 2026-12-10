import { newId, now, withLock, type Obj, type Store } from './core.js';
import { emit } from './events.js';
import { balanceTxn, getSessionRaw, publicSession } from './resources.js';

// Paying a checkout session with one of Stripe's test cards. Failures keep the session open (the guest can
// try again on the same link), like Stripe Checkout.

export const TEST_CARDS: Record<string, { code?: string; decline_code?: string; message?: string; label: string }> = {
  '4242424242424242': { label: 'succeeds' },
  '4000000000000002': { code: 'card_declined', decline_code: 'generic_decline', message: 'Your card was declined.', label: 'declined' },
  '4000000000009995': { code: 'card_declined', decline_code: 'insufficient_funds', message: 'Your card has insufficient funds.', label: 'insufficient funds' },
  '4000000000000127': { code: 'incorrect_cvc', message: "Your card's security code is incorrect.", label: 'incorrect CVC' },
  '4000000000000069': { code: 'expired_card', message: 'Your card has expired.', label: 'expired card' },
};

export type Card = { number: string; exp: string; cvc: string; name?: string; email?: string };
export type PayResult = { ok: true; session: Obj } | { ok: false; error: { code: string; message: string; decline_code?: string }; session: Obj };

/** Checks the card's form before "sending it to the bank". */
function cardProblem(c: Card): { code: string; message: string } | null {
  const digits = c.number.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return { code: 'incorrect_number', message: 'Your card number is incorrect.' };
  const m = c.exp.replace(/\s/g, '').match(/^(\d{2})\/?(\d{2}|\d{4})$/);
  if (!m) return { code: 'invalid_expiry_month', message: "Your card's expiration date is incomplete." };
  const month = Number(m[1]);
  const year = Number(m[2].length === 2 ? `20${m[2]}` : m[2]);
  const today = new Date();
  if (month < 1 || month > 12) return { code: 'invalid_expiry_month', message: "Your card's expiration month is invalid." };
  if (year < today.getUTCFullYear() || (year === today.getUTCFullYear() && month < today.getUTCMonth() + 1)) return { code: 'invalid_expiry_year', message: "Your card's expiration year is in the past." };
  if (!/^\d{3,4}$/.test(c.cvc.trim())) return { code: 'incomplete_cvc', message: "Your card's security code is incomplete." };
  return null;
}

/** Pays a session with a card. One attempt at a time per session, so a double-clicked Pay can't charge twice. */
export const paySession = (store: Store, sessionId: string, card: Card): Promise<PayResult> => withLock(`session:${sessionId}`, () => attempt(store, sessionId, card));

async function attempt(store: Store, sessionId: string, card: Card): Promise<PayResult> {
  const s = await getSessionRaw(store, sessionId);
  if (s.status !== 'open' || Number(s.expires_at) <= now()) {
    return { ok: false, error: { code: s.status === 'complete' ? 'already_paid' : 'session_expired', message: s.status === 'complete' ? 'This payment has already been made.' : 'This payment link has expired.' }, session: publicSession(s) };
  }
  const form = cardProblem(card);
  const digits = card.number.replace(/\D/g, '');
  const outcome = form ?? (TEST_CARDS[digits] ?? { code: 'card_declined', decline_code: 'generic_decline', message: 'Your card was declined. This is a test service: use a Stripe test card such as 4242 4242 4242 4242.' });

  // One PaymentIntent per session, reused across attempts.
  const piData = (s.payment_intent_data ?? {}) as { metadata?: Record<string, string>; description?: string };
  let pi = s.payment_intent ? await store.get(String(s.payment_intent)) : null;
  if (!pi) {
    pi = {
      id: newId('pi'),
      object: 'payment_intent',
      created: now(),
      livemode: false,
      amount: s.amount_total,
      amount_received: 0,
      currency: s.currency,
      customer: s.customer,
      description: piData.description ?? null,
      metadata: { ...(s.metadata as Record<string, string>), ...(piData.metadata ?? {}) },
      status: 'requires_payment_method',
      latest_charge: null,
      last_payment_error: null,
      payment_method_types: ['card'],
    };
    await emit(store, 'payment_intent.created', pi);
  }
  const last4 = digits.slice(-4);
  const billing = { name: card.name?.trim() || null, email: card.email?.trim() || null };

  if ('code' in outcome && outcome.code) {
    const charge: Obj = { id: newId('ch'), object: 'charge', created: now(), livemode: false, amount: s.amount_total, amount_captured: 0, amount_refunded: 0, currency: s.currency, paid: false, refunded: false, status: 'failed', payment_intent: pi.id, failure_code: outcome.code, failure_message: outcome.message, billing_details: billing, payment_method_details: { type: 'card', card: { brand: 'visa', last4 } }, metadata: pi.metadata, balance_transaction: null };
    await store.put(charge);
    pi.status = 'requires_payment_method';
    pi.last_payment_error = { type: 'card_error', code: outcome.code, decline_code: (outcome as { decline_code?: string }).decline_code, message: outcome.message, charge: charge.id };
    pi.latest_charge = charge.id;
    await store.put(pi);
    s.payment_intent = pi.id;
    await store.put(s);
    await emit(store, 'charge.failed', charge);
    await emit(store, 'payment_intent.payment_failed', pi);
    return { ok: false, error: { code: outcome.code, message: String(outcome.message), decline_code: (outcome as { decline_code?: string }).decline_code }, session: publicSession(s) };
  }

  const txn = await balanceTxn(store, Number(s.amount_total), String(s.currency), 'charge', `Payment for ${s.id}`);
  const charge: Obj = { id: newId('ch'), object: 'charge', created: now(), livemode: false, amount: s.amount_total, amount_captured: s.amount_total, amount_refunded: 0, currency: s.currency, paid: true, refunded: false, status: 'succeeded', captured: true, payment_intent: pi.id, failure_code: null, failure_message: null, billing_details: billing, payment_method_details: { type: 'card', card: { brand: 'visa', last4 } }, metadata: pi.metadata, balance_transaction: txn.id, receipt_url: null };
  await store.put(charge);
  pi.status = 'succeeded';
  pi.amount_received = s.amount_total;
  pi.latest_charge = charge.id;
  pi.last_payment_error = null;
  await store.put(pi);
  s.status = 'complete';
  s.payment_status = 'paid';
  s.payment_intent = pi.id;
  s.url = null;
  s.customer_details = { email: billing.email ?? s.customer_email ?? null, name: billing.name, phone: null };
  await store.put(s);
  await emit(store, 'charge.succeeded', charge);
  await emit(store, 'payment_intent.succeeded', pi);
  const out = publicSession(s);
  await emit(store, 'checkout.session.completed', out);
  return { ok: true, session: out };
}
