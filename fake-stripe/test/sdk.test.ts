import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { serve, type ServerType } from '@hono/node-server';
import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { openStore, type Store } from '../src/core.js';
import { flushWebhooks } from '../src/events.js';
import { tools } from '../src/mcp.js';
import { expireDue } from '../src/resources.js';

// The official Stripe SDK, unmodified, pointed at this service: if it works here, code written for Stripe works.

const KEY = 'sk_test_unit_key';
let api: ServerType;
let hooks: Server;
let base = '';
let store: Store;
let stripe: Stripe;
const received: { body: string; signature: string }[] = [];

beforeAll(async () => {
  store = await openStore(':memory:');
  const app = createApp(store, { secretKey: KEY, publicUrl: 'http://pay.test', accountName: 'Lakeside Test', accountEmail: 'pay@lakeside.test', currency: 'usd' });
  api = await new Promise<ServerType>((resolve) => {
    const s = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve(s));
  });
  const port = (api.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
  stripe = new Stripe(KEY, { host: '127.0.0.1', port, protocol: 'http', maxNetworkRetries: 0, telemetry: false });
  hooks = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      received.push({ body, signature: String(req.headers['stripe-signature']) });
      res.end('ok');
    });
  });
  await new Promise<void>((r) => hooks.listen(0, '127.0.0.1', r));
});
afterAll(() => {
  api.close();
  hooks.close();
});

const pay = (sessionId: string, card: string, cvc = '123') =>
  fetch(`${base}/c/pay/${sessionId}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ card_number: card, exp: '12/34', cvc, name: 'Ana Ruiz', email: 'ana@example.test' }),
    redirect: 'manual',
  });

describe('API with the official stripe SDK', () => {
  it('refuses a wrong key with Stripe’s authentication error', async () => {
    const wrong = new Stripe('sk_test_wrong', { host: '127.0.0.1', port: (api.address() as AddressInfo).port, protocol: 'http', maxNetworkRetries: 0, telemetry: false });
    await expect(wrong.customers.list()).rejects.toMatchObject({ type: 'StripeAuthenticationError' });
  });

  it('creates, updates, lists and pages customers; unknown ids are resource_missing', async () => {
    const a = await stripe.customers.create({ email: 'a@x.test', name: 'A', metadata: { hotel: 'lakeside', tmp: 'x' } });
    const b = await stripe.customers.create({ email: 'b@x.test', name: 'B' });
    expect(a.id).toMatch(/^cus_/);
    const updated = await stripe.customers.update(a.id, { phone: '+13855550100', metadata: { tmp: '' } });
    expect(updated).toMatchObject({ phone: '+13855550100', metadata: { hotel: 'lakeside' } });
    const page1 = await stripe.customers.list({ limit: 1 });
    expect(page1).toMatchObject({ object: 'list', has_more: true });
    expect(page1.data[0].id).toBe(b.id); // newest first
    const page2 = await stripe.customers.list({ limit: 1, starting_after: b.id });
    expect(page2.data[0].id).toBe(a.id);
    expect((await stripe.customers.list({ email: 'a@x.test' })).data.map((c) => c.id)).toEqual([a.id]);
    await expect(stripe.customers.retrieve('cus_nope')).rejects.toMatchObject({ type: 'StripeInvalidRequestError', code: 'resource_missing' });
  });

  it('makes payment links that open a fresh checkout for each visit', async () => {
    const product = await stripe.products.create({ name: 'Gift card $100', default_price_data: { currency: 'usd', unit_amount: 10000 } });
    expect(product.default_price).toMatch(/^price_/);
    const link = await stripe.paymentLinks.create({ line_items: [{ price: String(product.default_price), quantity: 1 }], metadata: { kind: 'gift_card' } });
    expect(link.url).toBe(`http://pay.test/pay/${link.id}`);
    const visit = await fetch(`${base}/pay/${link.id}`, { redirect: 'manual' });
    expect(visit.status).toBe(303);
    expect(visit.headers.get('location')).toMatch(/^\/c\/pay\/cs_test_/);
    expect((await stripe.paymentLinks.listLineItems(link.id)).data[0]).toMatchObject({ description: 'Gift card $100', amount_total: 10000 });
    await stripe.paymentLinks.update(link.id, { active: false });
    expect((await fetch(`${base}/pay/${link.id}`)).status).toBe(410);
  });

  it('runs a checkout: wrong CVC keeps it open, a good card pays it, and a signed webhook arrives', async () => {
    const endpoint = await stripe.webhookEndpoints.create({ url: `http://127.0.0.1:${(hooks.address() as AddressInfo).port}/hook`, enabled_events: ['checkout.session.completed', 'payment_intent.payment_failed'] });
    expect(endpoint.secret).toMatch(/^whsec_/);
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [
        { price_data: { currency: 'usd', unit_amount: 16250, product_data: { name: 'Deposit: Suite, Jan 12–14' } }, quantity: 1 },
        { price_data: { currency: 'usd', unit_amount: 5000, product_data: { name: 'Pet fee' } }, quantity: 2 },
      ],
      metadata: { hotel: 'resnexus-19175', booking: 'dx123' },
      success_url: 'https://example.test/thanks?s={CHECKOUT_SESSION_ID}',
    });
    expect(session).toMatchObject({ status: 'open', payment_status: 'unpaid', amount_total: 26250, url: `http://pay.test/c/pay/${session.id}` });
    expect((await stripe.checkout.sessions.retrieve(session.id, { expand: ['line_items'] })).line_items?.data).toHaveLength(2);

    expect((await pay(session.id, '4000000000000127')).status).toBe(402);
    const afterCvc = await stripe.checkout.sessions.retrieve(session.id, { expand: ['payment_intent'] });
    expect(afterCvc.status).toBe('open');
    expect((afterCvc.payment_intent as Stripe.PaymentIntent).last_payment_error?.code).toBe('incorrect_cvc');

    const ok = await pay(session.id, '4242 4242 4242 4242');
    expect(ok.status).toBe(303);
    expect(ok.headers.get('location')).toBe(`https://example.test/thanks?s=${session.id}`);
    const paid = await stripe.checkout.sessions.retrieve(session.id);
    expect(paid).toMatchObject({ status: 'complete', payment_status: 'paid', customer_details: { email: 'ana@example.test' } });
    const pi = await stripe.paymentIntents.retrieve(String(paid.payment_intent));
    expect(pi).toMatchObject({ status: 'succeeded', amount_received: 26250, metadata: { booking: 'dx123' } });
    expect((await pay(session.id, '4242424242424242')).status).toBe(402); // already paid

    await flushWebhooks();
    const events = received.map((r) => stripe.webhooks.constructEvent(r.body, r.signature, endpoint.secret!));
    expect(events.map((e) => e.type)).toEqual(['payment_intent.payment_failed', 'checkout.session.completed']);
    expect((events[1].data.object as Stripe.Checkout.Session).metadata).toEqual({ hotel: 'resnexus-19175', booking: 'dx123' });
    expect(() => stripe.webhooks.constructEvent(received[1].body, received[1].signature, 'whsec_wrong')).toThrow();
    expect((await stripe.events.list({ type: 'checkout.session.*' })).data[0].type).toBe('checkout.session.completed');

    // Refunds: partial, then the rest; never more than was paid.
    const part = await stripe.refunds.create({ payment_intent: pi.id, amount: 10000, reason: 'requested_by_customer' });
    expect(part).toMatchObject({ status: 'succeeded', amount: 10000 });
    await expect(stripe.refunds.create({ payment_intent: pi.id, amount: 20000 })).rejects.toMatchObject({ code: 'amount_too_large' });
    const rest = await stripe.refunds.create({ payment_intent: pi.id });
    expect(rest.amount).toBe(16250);
    expect(await stripe.charges.retrieve(String(pi.latest_charge))).toMatchObject({ refunded: true, amount_refunded: 26250 });
    const fee = Math.round(26250 * 0.029) + 30;
    expect((await stripe.balance.retrieve()).available[0].amount).toBe(-fee);
  });

  it('declined cards fail, sessions expire on request or when their time is up', async () => {
    const mk = (expires_at?: number) => stripe.checkout.sessions.create({ mode: 'payment', line_items: [{ price_data: { currency: 'usd', unit_amount: 3500, product_data: { name: 'Late check-out' } }, quantity: 1 }], expires_at });
    const s1 = await mk();
    expect((await pay(s1.id, '4000000000000002')).status).toBe(402);
    expect((await stripe.checkout.sessions.expire(s1.id)).status).toBe('expired');
    await expect(stripe.checkout.sessions.expire(s1.id)).rejects.toMatchObject({ type: 'StripeInvalidRequestError' });
    const s2 = await mk(Math.floor(Date.now() / 1000) + 1);
    await new Promise((r) => setTimeout(r, 1100));
    expect(await expireDue(store)).toBeGreaterThanOrEqual(1);
    expect((await stripe.checkout.sessions.retrieve(s2.id)).status).toBe('expired');
    expect((await pay(s2.id, '4242424242424242')).status).toBe(402);
    await expect(stripe.checkout.sessions.create({ mode: 'subscription', line_items: [{ price: 'price_x', quantity: 1 }] })).rejects.toMatchObject({ type: 'StripeInvalidRequestError' });
  });

  it('honours idempotency keys', async () => {
    const a = await stripe.customers.create({ email: 'same@x.test' }, { idempotencyKey: 'k-1' });
    const b = await stripe.customers.create({ email: 'same@x.test' }, { idempotencyKey: 'k-1' });
    expect(b.id).toBe(a.id);
  });
});

describe('MCP tools (same names as Stripe’s MCP)', () => {
  const t = () => tools({ url: base, key: KEY });
  it('searches and explains methods', async () => {
    expect((await t().stripe_api_search.run({ query: 'refund a payment' })).map((m) => m.method)).toContain('refunds.create');
    expect(await t().stripe_api_details.run({ method: 'POST /v1/checkout/sessions' })).toMatchObject({ id: 'checkout.sessions.create' });
  });
  it('reads with GET methods only and writes with POST/DELETE only', async () => {
    expect(await t().stripe_api_read.run({ method: 'customers.list', params: { limit: 2 } })).toMatchObject({ object: 'list' });
    expect(await t().stripe_api_read.run({ method: 'refunds.create' })).toMatchObject({ error: expect.stringMatching(/stripe_api_write/) });
    const link = (await t().stripe_api_write.run({ method: 'checkout.sessions.create', params: { mode: 'payment', line_items: [{ price_data: { currency: 'usd', unit_amount: 2500, product_data: { name: 'Firepit kit' } }, quantity: 1 }] } })) as { id: string; url: string };
    expect(link.url).toContain(link.id);
    expect(await t().stripe_api_read.run({ method: 'checkout.sessions.retrieve', params: { id: link.id } })).toMatchObject({ id: link.id, status: 'open' });
    expect(await t().stripe_api_read.run({ method: 'checkout.sessions.retrieve', params: { id: 'cs_test_missing' } })).toMatchObject({ status: 404 });
  });
  it('summarises the account, balance and docs', async () => {
    expect(await t().get_stripe_account_info.run()).toMatchObject({ object: 'account', business_profile: { name: 'Lakeside Test' } });
    expect(await t().get_balance_summary.run({ days: 30 })).toMatchObject({ charges: { count: 1 }, refunds: { count: 2 } });
    expect((await t().search_stripe_documentation.run({ question: 'card failed incorrect cvc retry' })) as unknown[]).not.toHaveLength(0);
  });
});

describe('review fixes: concurrency, validation, auth', () => {
  it('a double-clicked Pay charges once, and simultaneous refunds can’t exceed the charge', async () => {
    const s = await stripe.checkout.sessions.create({ mode: 'payment', line_items: [{ price_data: { currency: 'usd', unit_amount: 5000, product_data: { name: 'Deposit' } }, quantity: 1 }] });
    const [a, b] = await Promise.all([pay(s.id, '4242424242424242'), pay(s.id, '4242424242424242')]);
    expect([a.status, b.status].sort()).toEqual([303 === a.status || 303 === b.status ? 303 : 200, 402].sort());
    const charges = await stripe.charges.list({ payment_intent: String((await stripe.checkout.sessions.retrieve(s.id)).payment_intent) });
    expect(charges.data.filter((c) => c.status === 'succeeded')).toHaveLength(1);
    const pi = String((await stripe.checkout.sessions.retrieve(s.id)).payment_intent);
    const results = await Promise.allSettled([stripe.refunds.create({ payment_intent: pi, amount: 4000 }), stripe.refunds.create({ payment_intent: pi, amount: 4000 })]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await stripe.charges.retrieve(charges.data[0].id)).amount_refunded).toBe(4000);
  });

  it('refuses bad currencies, invalid refunds without touching the balance, and a reused idempotency key with other parameters', async () => {
    await expect(stripe.prices.create({ currency: 'xyz', unit_amount: 100, product_data: { name: 'x' } })).rejects.toMatchObject({ param: 'currency' });
    const before = (await stripe.balance.retrieve()).available[0].amount;
    await expect(stripe.refunds.create({ payment_intent: 'pi_missing' })).rejects.toMatchObject({ code: 'resource_missing' });
    await expect(stripe.refunds.create({ charge: 'ch_x', reason: 'bored' as never })).rejects.toMatchObject({ param: 'reason' });
    expect((await stripe.balance.retrieve()).available[0].amount).toBe(before);
    await stripe.customers.create({ email: 'one@x.test' }, { idempotencyKey: 'k-2' });
    await expect(stripe.customers.create({ email: 'two@x.test' }, { idempotencyKey: 'k-2' })).rejects.toMatchObject({ type: 'StripeIdempotencyError' });
  });

  it('the dashboard needs the secret key', async () => {
    expect((await fetch(`${base}/`)).status).toBe(401);
    expect((await fetch(`${base}/`, { headers: { authorization: `Basic ${Buffer.from(`${KEY}:`).toString('base64')}` } })).status).toBe(200);
  });
});
