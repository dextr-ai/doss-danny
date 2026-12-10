import Stripe from 'stripe';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runTool, type ToolCtx } from '../src/danny/tools.js';
import { handlePaymentEvent } from '../src/danny/payment-events.js';
import { RulesSchema } from '../src/hotelkit/configs/index.js';
import { HotelSchema, type HotelBundle } from '../src/hotelkit/schema.js';
import { buildSystemPrompt } from '../src/hotelkit/prompt.js';
import { configuredKeys } from '../src/hotelkit/sop.js';
import * as pms from '../src/dextr-pms/store.js';
import { listTasks, setTaskStatus } from '../src/dextr-pms/tasks.js';
import { listPayments, paymentById } from '../src/dextr-pms/payments.js';
import { providerFromEnv, type PaymentProvider } from '../src/payments/provider.js';
import { freshDb } from './helpers.js';

// Jobs for the team (what ResNexus can't take by API) and payment links, driven by the hotel's settings.

const calls: { endpoint: string; body?: Record<string, unknown> }[] = [];
function fakeResNexus() {
  calls.length = 0;
  let adds = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const endpoint = new URL(url).pathname.split('/').pop()!;
      const raw = init?.body ? String(init.body) : undefined;
      const body = raw === undefined ? undefined : raw.startsWith('{') ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
      calls.push({ endpoint, body });
      if (endpoint === 'Messages.json') return { ok: true, status: 201, text: async () => '{"sid":"SM1"}', json: async () => ({ sid: 'SM1' }) } as unknown as Response;
      const reply = (j: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify(j), json: async () => j }) as unknown as Response;
      if (endpoint === 'getAllAvailability') return reply({ groups: [{ unit_group_id: 11549, unit_group_name: 'Suite', rate: 300, taxes: 30, fees: 20, amountCharged: 175, number_of_units_available: 2, rate_for_date_list: [] }] });
      if (endpoint === 'getquote') return reply({ available: 'Y', base_rate: 300, taxes: 30, fees: 20, amountCharged: 175, rate_for_date_list: [{ ResDate: '2027-01-10', Rate: 150 }, { ResDate: '2027-01-11', Rate: 150 }] });
      if (endpoint === 'addreservation') return reply({ reservation_id: 2000 + ++adds, response_errors: [] });
      return reply({ response_errors: [] });
    }),
  );
}
afterEach(() => vi.unstubAllGlobals());

/** A payment provider that keeps checkouts in memory. */
function fakeProvider() {
  const sessions = new Map<string, { status: 'open' | 'complete' | 'expired'; paid: boolean; error?: { code: string; message: string }; items: unknown; metadata: Record<string, string> }>();
  let n = 0;
  const provider: PaymentProvider = {
    async createCheckout(c) {
      const id = `cs_test_${++n}`;
      sessions.set(id, { status: 'open', paid: false, items: c.items, metadata: c.metadata });
      return { id, url: `https://pay.test/c/pay/${id}`, expires_at: new Date(Date.now() + c.expiresInMinutes * 60_000).toISOString() };
    },
    async checkoutState(id) {
      const s = sessions.get(id)!;
      return { status: s.status, paid: s.paid, error: s.error };
    },
    async expireCheckout(id) {
      const s = sessions.get(id);
      if (s && s.status === 'open') s.status = 'expired';
    },
    verifyEvent: () => {
      throw new Error('not used');
    },
  };
  return { provider, sessions };
}

const ALL = ['check_availability', 'create_reservation', 'modify_reservation', 'cancel_reservation', 'request_extra', 'list_extras', 'check_payment', 'resend_payment_link'];
async function ctx(rules: Record<string, unknown>, extra: Partial<ToolCtx> = {}): Promise<ToolCtx> {
  return {
    bundle: {
      hotel: HotelSchema.parse({ slug: 'lakeside', name: 'Lakeside', timezone: 'America/Denver', rooms: { '11549': 'Suite' }, pms: { provider: 'resnexus', business_id: '1', write_enabled: true } }),
      rules: RulesSchema.parse(rules),
      facts: {},
      tools: Object.fromEntries(ALL.map((t) => [t, { channels: ['voice'] }])),
      capabilities: { provider: 'resnexus', capabilities: {} },
      sections: [],
      kb: [],
      sop: null,
    } as HotelBundle,
    pms: { username: 'u', password: 'p' },
    sms: null,
    db: await freshDb(),
    callId: 'call-1',
    callerPhone: '+13855550100',
    now: new Date('2027-01-05T17:00:00Z'),
    ...extra,
  };
}
const run = async (c: ToolCtx, name: string, args: object) => {
  const r = await runTool(c, name, args);
  if (r.error) throw new Error(r.error);
  return r.result as Record<string, any>;
};

const pets = { base: { allowed: true, max_per_room: 2, fee: { amount: 25, per: 'pet_per_night' } } };
const lengthDiscount = { rules: [{ min_nights: 2, percent: 10 }] };
const guest = { arrival: '2027-01-10', departure: '2027-01-12', first_name: 'Ana', last_name: 'Ruiz', phone: '+13855550100' };
const catalog = {
  items: [
    { id: 'late-checkout', name: 'Late check-out', kind: 'add_on', description: 'Until 1 PM', price: 35 },
    { id: 'gift-card', name: 'Gift card', kind: 'gift_card', description: 'For a future stay', price: 100, amounts: [50, 100, 250] },
  ],
};

describe('jobs for the team', () => {
  it('a booking with pets and a stay discount creates both jobs; a change replaces them; cancelling closes them', async () => {
    fakeResNexus();
    const c = await ctx({ pets, length_of_stay_discount: lengthDiscount, reservation_changes: { modify: 'self_service', cancel: 'self_service' } });
    const out = await run(c, 'create_reservation', { ...guest, rooms: [{ room_type_id: '11549', adults: 2, pets: 1 }] });
    expect(out.booked).toBe(true);
    const open = await listTasks(c.db, 'lakeside', { status: 'open' });
    expect(open.map((t) => [t.type, t.title]).sort()).toEqual([
      ['pet_fee', 'Add the $50 pet fee (1 pet(s), 2 night(s)) to reservation #2001 in ResNexus.'],
      ['stay_discount', 'Apply the 10% length-of-stay discount (-$30) to reservation #2001 in ResNexus.'],
    ]);
    // The team adds the pet fee, then the guest stays a night longer: the new pet fee job says to replace it.
    await setTaskStatus(c.db, 'lakeside', open.find((t) => t.type === 'pet_fee')!.id, 'done', 'Sam');
    await run(c, 'modify_reservation', { method: 'caller_id', booking: '2001', departure: '2027-01-13' });
    const after = await listTasks(c.db, 'lakeside', { status: 'open' });
    expect(after.find((t) => t.type === 'pet_fee')?.title).toBe('Add the $75 pet fee (1 pet(s), 3 night(s)) to reservation #2001 (booking changed: replace the amount added before) in ResNexus.');
    expect(after.find((t) => t.type === 'stay_discount')?.title).toContain('(-$30)');
    expect((await listTasks(c.db, 'lakeside', { status: 'cancelled' })).length).toBe(1); // the old discount job
    await run(c, 'cancel_reservation', { method: 'caller_id', booking: '2001', confirm: true });
    expect(await listTasks(c.db, 'lakeside', { status: 'open' })).toEqual([]);
  });

  it('wording and which jobs exist come from the staff_tasks setting', async () => {
    fakeResNexus();
    const c = await ctx({ pets, staff_tasks: { pet_fee: { text: 'PET {amount} -> #{confirmation}' }, stay_discount: { create: false } }, length_of_stay_discount: lengthDiscount });
    await run(c, 'create_reservation', { ...guest, rooms: [{ room_type_id: '11549', adults: 2, pets: 2 }] });
    expect((await listTasks(c.db, 'lakeside')).map((t) => t.title)).toEqual(['PET $100 -> #2001']);
  });

  it('extras and gift cards become jobs (without payment links, the team collects)', async () => {
    const c = await ctx({ catalog });
    // Danny's gift card instructions send him to list_extras for the amounts.
    expect((await run(c, 'list_extras', {})).extras.find((e: { item_id: string }) => e.item_id === 'gift-card')).toMatchObject({ amounts: [50, 100, 250] });
    expect(await run(c, 'request_extra', { item_id: 'late-checkout', guest_name: 'Ana Ruiz', phone: '+13855550100', confirmation: '2001' })).toMatchObject({ requested: true, total: 35 });
    expect(await run(c, 'request_extra', { item_id: 'gift-card', guest_name: 'Ana Ruiz', phone: '+13855550100', amount: 75 })).toMatchObject({ requested: false, reason: expect.stringMatching(/\$50, \$100, \$250/) });
    await run(c, 'request_extra', { item_id: 'gift-card', guest_name: 'Ana Ruiz', phone: '+13855550100', amount: 250 });
    expect((await listTasks(c.db, 'lakeside')).map((t) => t.title)).toEqual([
      'Issue a $250 gift card in ResNexus for Ana Ruiz (+13855550100).',
      'Add 1 × Late check-out ($35) for Ana Ruiz to reservation #2001 in ResNexus.',
    ]);
  });

  it('adult and child seats for one event draw from the event’s capacity', async () => {
    const events = [{ id: 'thanksgiving', name: 'Thanksgiving dinner', date: '2027-11-25', description: 'Dinner', capacity: 3, booking: 'request' }];
    const seats = { items: [
      { id: 'tg-adult', name: 'Thanksgiving dinner: adult', kind: 'event_seat', event_id: 'thanksgiving', description: 'Adult seat', price: 45, price_unit: 'per_person', max_per_order: 10 },
      { id: 'tg-child', name: 'Thanksgiving dinner: child', kind: 'event_seat', event_id: 'thanksgiving', description: 'Child seat', price: 20, price_unit: 'per_person', max_per_order: 10 },
    ] };
    const c = await ctx({ events, catalog: seats });
    const order = (item_id: string, quantity: number) => run(c, 'request_extra', { item_id, quantity, guest_name: 'Ana Ruiz', phone: '+13855550100' });
    expect(await order('tg-adult', 2)).toMatchObject({ requested: true, total: 90 });
    expect(await order('tg-child', 2)).toMatchObject({ requested: false, reason: 'Only 1 left.' });
    expect(await order('tg-child', 1)).toMatchObject({ requested: true, total: 20 });
    expect((await run(c, 'list_extras', {})).extras.map((e: { stock: unknown }) => e.stock)).toEqual([0, 0]);
  });

  it('a room promotion: with its code it comes off the rate, the bigger discount wins, and the team gets a job', async () => {
    fakeResNexus();
    const promotions = [{ id: 'winter10', name: 'Winter offer', from: '2027-01-01', to: '2027-01-31', description: 'Winter stays', percent: 10, code: 'WINTER10', applies_to: ['rooms'], arrival_from: '2027-01-01', arrival_to: '2027-01-31', mention: 'proactively' }];
    const rules = { promotions, length_of_stay_discount: { rules: [{ min_nights: 7, percent: 15 }] }, reservation_changes: { modify: 'self_service', cancel: 'self_service' } };
    const c = await ctx(rules, { now: new Date('2027-01-05T17:00:00Z') });
    const priced = async (code?: string) => {
      const out = await run(c, 'check_availability', { arrival: '2027-01-10', departure: '2027-01-12', adults: 2, ...(code ? { promo_code: code } : {}) });
      return out.options?.[0];
    };
    expect((await priced())?.promotion).toBeUndefined(); // no code, no discount
    expect((await priced('winter10'))).toMatchObject({ promotion: { name: 'Winter offer', percent: 10, amount: 30 }, total: 320 });
    // 7 nights: the 15% length-of-stay discount is bigger, so the promotion doesn't apply on top.
    const week = await run(c, 'check_availability', { arrival: '2027-01-10', departure: '2027-01-17', adults: 2, promo_code: 'WINTER10' });
    expect(week.options[0]).toMatchObject({ stay_discount: { percent: 15 } });
    expect(week.options[0].promotion).toBeUndefined();

    const booked = await run(c, 'create_reservation', { ...guest, promo_code: 'WINTER10', rooms: [{ room_type_id: '11549', adults: 2 }] });
    expect(booked).toMatchObject({ booked: true, total: 320 });
    expect(String(calls.find((x) => x.endpoint === 'addreservation')?.body?.notes_from_partner)).toContain('Winter offer (code WINTER10) 10% = -$30');
    expect((await listTasks(c.db, 'lakeside', { status: 'open' })).map((t) => t.title)).toEqual(['Apply the Winter offer (WINTER10) discount (10%, -$30) to reservation #2001 in ResNexus.']);
    // A one-night-longer stay keeps the code: the job is replaced with the new amount.
    await run(c, 'modify_reservation', { method: 'caller_id', booking: '2001', departure: '2027-01-13' });
    expect((await listTasks(c.db, 'lakeside', { status: 'open' })).map((t) => t.title)).toEqual(['Apply the Winter offer (WINTER10) discount (10%, -$30) to reservation #2001 in ResNexus.']);
  });

  it('a defaulted setting only counts for the SOP once the hotel changes it', () => {
    expect(configuredKeys(RulesSchema.parse({}))).not.toContain('staff_tasks');
    expect(configuredKeys(RulesSchema.parse({ staff_tasks: { gift_card: { create: false } } }))).toContain('staff_tasks');
  });
});

const payments = { deposit: 'link', pet_fee: 'link', extras: 'link', gift_cards: 'link', link_expires_minutes: 30 };

describe('payment links', () => {
  it('after booking, one link for the deposit and pet fee; check_payment and resend follow it', async () => {
    fakeResNexus();
    const { provider, sessions } = fakeProvider();
    const c = await ctx({ pets, payments, deposit: { tiers: [{ type: 'percentage', value: 50 }] } }, { payments: provider });
    const out = await run(c, 'create_reservation', { ...guest, rooms: [{ room_type_id: '11549', adults: 2, pets: 1 }] });
    expect(out.payment).toMatchObject({ link_sent: true, amount: 225, expires_in_minutes: 30 }); // 50% of $350 + $50 pet fee
    const [p] = await listPayments(c.db, 'lakeside');
    expect(p).toMatchObject({ kind: 'booking', status: 'open', external_ids: [expect.stringMatching(/^dx/)], confirmation: '2001' });
    expect(p.items.map((i) => i.name)).toEqual(['Deposit: Suite, 2027-01-10 to 2027-01-12 (#2001)', 'Pet fee: 1 pet(s), Suite (#2001)']);

    // Wrong CVV: Danny can say why and resend the same (still valid) link.
    sessions.get(p.id)!.error = { code: 'incorrect_cvc', message: 'Your card’s security code is incorrect.' };
    expect(await run(c, 'check_payment', { payment_id: p.id })).toMatchObject({ status: 'open', card_problem: expect.stringMatching(/security code/) });
    expect(await run(c, 'resend_payment_link', { payment_id: p.id })).toMatchObject({ sent: true, same_link: true });
    sessions.get(p.id)!.paid = true;
    sessions.get(p.id)!.status = 'complete';
    expect(await run(c, 'check_payment', {})).toMatchObject({ status: 'paid' });
    expect((await paymentById(c.db, 'lakeside', p.id))?.status).toBe('paid');
  });

  it('an expired link is replaced by a new one for the same items; other callers can’t see a payment', async () => {
    fakeResNexus();
    const { provider, sessions } = fakeProvider();
    const c = await ctx({ payments, deposit: { tiers: [{ type: 'percentage', value: 50 }] } }, { payments: provider });
    await run(c, 'create_reservation', { ...guest, rooms: [{ room_type_id: '11549', adults: 2 }] });
    const [p] = await listPayments(c.db, 'lakeside');
    sessions.get(p.id)!.status = 'expired';
    const resent = await run(c, 'resend_payment_link', {});
    expect(resent).toMatchObject({ sent: true, same_link: false });
    expect((await paymentById(c.db, 'lakeside', resent.payment_id))).toMatchObject({ replaces: p.id, amount: p.amount });
    const stranger = { ...c, callId: 'call-2', callerPhone: '+18015550199' };
    expect(await run(stranger, 'check_payment', { payment_id: p.id })).toMatchObject({ found: false });
  });

  it('gift cards: the running promotion comes off when paid by link, up to its limit', async () => {
    const { provider, sessions } = fakeProvider();
    const promotions = [{ id: 'holiday', name: 'Holiday sale', from: '2027-01-01', to: '2027-01-31', description: 'Gift cards', tiers: [{ until: '2027-01-31', percent: 15, code: 'HOLIDAY15' }], max_amount: 500, applies_to: ['gift_cards'] }];
    const c = await ctx({ catalog, payments, promotions }, { payments: provider });
    const out = await run(c, 'request_extra', { item_id: 'gift-card', guest_name: 'Ana Ruiz', phone: '+13855550100', amount: 100 });
    expect(out).toMatchObject({ requested: true, total: 85, value: 100, promotion: { percent: 15, code: 'HOLIDAY15' }, payment: { link_sent: true, amount: 85 } });
    expect([...sessions.values()][0].metadata).toMatchObject({ hotel: 'lakeside', kind: 'gift_card' });
    expect(await run(c, 'request_extra', { item_id: 'gift-card', guest_name: 'Ana Ruiz', phone: '+13855550100', amount: 250, quantity: 3 })).toMatchObject({ requested: false, reason: expect.stringMatching(/up to \$500/) });
  });
});

describe('texts to the guest', () => {
  it('with a deposit link, the guest gets only the link; the booking confirmation comes with the receipt once paid', async () => {
    fakeResNexus();
    const { provider } = fakeProvider();
    const sms = { accountSid: 'AC1', authToken: 't', from: '+15550001' };
    const c = await ctx({ pets, payments, deposit: { tiers: [{ type: 'percentage', value: 50 }] } }, { payments: provider, sms });
    const texts = () => calls.filter((x) => x.endpoint === 'Messages.json');
    const out = await run(c, 'create_reservation', { ...guest, rooms: [{ room_type_id: '11549', adults: 2, pets: 1 }] });
    expect(out).toMatchObject({ booked: true, text_sent: false, next: expect.stringMatching(/confirmation is texted once they pay/) });
    expect(texts().map((t) => t.body?.Body)).toEqual([expect.stringMatching(/^Lakeside: please pay \$225 for the deposit and pet fee for booking #2001 here: https:\/\/pay\.test/)]);
    const [p] = await listPayments(c.db, 'lakeside');
    await handlePaymentEvent({ db: c.db, bundle: () => c.bundle, pms: c.pms, sms }, { id: 'e', object: 'event', type: 'checkout.session.completed', data: { object: { id: p.id, metadata: { hotel: 'lakeside' } } } } as unknown as Stripe.Event);
    expect(texts()[1].body?.Body).toMatch(/you.re booked! Confirmation #2001, Sun, Jan 10 to Tue, Jan 12, 2 adults, 1 pet\..* We received your payment of \$225\.$/);
  });

  it('without a deposit link, the confirmation goes at booking', async () => {
    fakeResNexus();
    const sms = { accountSid: 'AC1', authToken: 't', from: '+15550001' };
    const c = await ctx({}, { sms });
    expect(await run(c, 'create_reservation', { ...guest, rooms: [{ room_type_id: '11549', adults: 2 }] })).toMatchObject({ booked: true, text_sent: true });
  });
});

describe('payment webhooks', () => {
  async function booked(rules: Record<string, unknown>) {
    fakeResNexus();
    const { provider } = fakeProvider();
    const c = await ctx({ pets, payments: { ...payments, ...(rules.payments as object) }, deposit: { tiers: [{ type: 'percentage', value: 50 }] } }, { payments: provider });
    await run(c, 'create_reservation', { ...guest, rooms: [{ room_type_id: '11549', adults: 2, pets: 1 }] });
    const [p] = await listPayments(c.db, 'lakeside');
    const deps = { db: c.db, bundle: () => c.bundle, pms: c.pms, sms: null };
    const event = (type: string, object: object) => ({ id: 'evt_1', object: 'event', type, data: { object } }) as unknown as Stripe.Event;
    return { c, p, deps, event };
  }

  it('paid: the payment is recorded once and the pet fee job says it was paid online', async () => {
    const { c, p, deps, event } = await booked({});
    const done = event('checkout.session.completed', { id: p.id, metadata: { hotel: 'lakeside' }, payment_intent: 'pi_1' });
    expect(await handlePaymentEvent(deps, done)).toBe('paid');
    expect(await handlePaymentEvent(deps, done)).toBe('already recorded');
    expect((await paymentById(c.db, 'lakeside', p.id))).toMatchObject({ status: 'paid', payment_intent: 'pi_1' });
    expect((await listTasks(c.db, 'lakeside', { type: 'pet_fee' }))[0].title).toMatch(/Pet fee paid online: record it as paid\.$/);
    // Refunds update it too.
    expect(await handlePaymentEvent(deps, event('charge.refunded', { id: 'ch_1', metadata: { hotel: 'lakeside' }, payment_intent: 'pi_1', amount_refunded: 5000 }))).toBe('refunded');
    expect((await paymentById(c.db, 'lakeside', p.id))).toMatchObject({ status: 'partially_refunded', refunded: 50 });
  });

  it('expired unpaid: keep the booking and give the team a job, or cancel it, per the setting', async () => {
    const kept = await booked({});
    expect(await kept.deps.bundle().rules.payments?.unpaid_deposit).toBe('keep_and_task');
    expect(await handlePaymentEvent(kept.deps, kept.event('checkout.session.expired', { id: kept.p.id, metadata: { hotel: 'lakeside' } }))).toBe('expired: booking kept, job created');
    expect((await listTasks(kept.c.db, 'lakeside', { type: 'unpaid_deposit' }))[0].title).toBe('The $225 deposit for reservation #2001 wasn’t paid before the link expired: the booking is kept; call the guest to arrange payment.');
    expect((await pms.ledgerBooking(kept.c.db, 'lakeside', kept.p.external_ids[0]))?.status).toBe('booked');

    const cancelled = await booked({ payments: { unpaid_deposit: 'cancel' } });
    expect(await handlePaymentEvent(cancelled.deps, cancelled.event('checkout.session.expired', { id: cancelled.p.id, metadata: { hotel: 'lakeside' } }))).toBe('expired: booking cancelled');
    expect(calls.some((x) => x.endpoint === 'cancelreservation')).toBe(true);
    expect((await pms.ledgerBooking(cancelled.c.db, 'lakeside', cancelled.p.external_ids[0]))?.status).toBe('cancelled');
    expect((await listTasks(cancelled.c.db, 'lakeside', { type: 'unpaid_deposit' }))[0].title).toMatch(/the booking was cancelled\.$/);
  });

  it('ignores events that aren’t Dextr payments, and a replaced link’s expiry', async () => {
    const { deps, event, c } = await booked({});
    expect(await handlePaymentEvent(deps, event('checkout.session.completed', { id: 'cs_other', metadata: {} }))).toMatch(/^ignored/);
    expect(await handlePaymentEvent(deps, event('checkout.session.completed', { id: 'cs_unknown', metadata: { hotel: 'lakeside' } }))).toMatch(/^ignored/);
    void c;
  });

  it('only accepts webhooks signed with the shared secret (official SDK signature)', () => {
    const provider = providerFromEnv({ STRIPE_API_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_test' } as NodeJS.ProcessEnv)!;
    const payload = JSON.stringify({ id: 'evt_1', object: 'event', type: 'checkout.session.completed', data: { object: {} } });
    const header = Stripe.webhooks.generateTestHeaderString({ payload, secret: 'whsec_test' });
    expect(provider.verifyEvent(payload, header).id).toBe('evt_1');
    expect(() => provider.verifyEvent(payload, Stripe.webhooks.generateTestHeaderString({ payload, secret: 'whsec_other' }))).toThrow();
    expect(providerFromEnv({} as NodeJS.ProcessEnv)).toBeNull();
  });
});

describe('what Danny is told', () => {
  it('lookups offer only the ways the hotel allows', async () => {
    const { buildAssistant } = await import('../src/danny/vapi.js');
    const c = await ctx({ reservation_lookup: { methods: ['confirmation'], verify_last_name: 'always' } });
    const b = { ...c.bundle, tools: { ...c.bundle.tools, find_reservation: { channels: ['voice'] } } } as unknown as HotelBundle;
    const tool = buildAssistant(b, { publicBaseUrl: 'https://x.test' }).model.tools.find((t: { function: { name: string } }) => t.function.name === 'find_reservation')!;
    expect((tool.function.parameters as { properties: { method: { enum: string[] } } }).properties.method.enum).toEqual(['confirmation']);
  });

  it('a payments section from the setting, only when the payment tools are on', async () => {
    const c = await ctx({ payments: { ...payments, unpaid_deposit: 'cancel' } });
    const prompt = buildSystemPrompt(c.bundle);
    expect(prompt).toContain('# How guests pay');
    expect(prompt).toContain('the booking is cancelled');
    const off = { ...c.bundle, tools: { ...c.bundle.tools, check_payment: { channels: [] } } } as unknown as HotelBundle;
    expect(buildSystemPrompt(off)).not.toContain('# How guests pay');
  });
});

describe('payment review fixes', () => {
  const gift = (c: ToolCtx, amount = 100) => run(c, 'request_extra', { item_id: 'gift-card', guest_name: 'Ana Ruiz', phone: '+13855550100', amount });
  const depsOf = (c: ToolCtx) => ({ db: c.db, bundle: () => c.bundle, pms: c.pms, sms: null });
  const evt = (type: string, object: object) => ({ id: 'evt', object: 'event', type, data: { object } }) as unknown as Stripe.Event;

  it('paid seen first by check_payment: the follow-ups run once, the webhook adds the payment intent, a refund is still recorded', async () => {
    const { provider, sessions } = fakeProvider();
    const c = await ctx({ catalog, payments }, { payments: provider });
    const out = await gift(c);
    expect(await listTasks(c.db, 'lakeside')).toEqual([]); // no job until it's paid
    const s = sessions.get(out.payment.payment_id)!;
    Object.assign(s, { paid: true, status: 'complete' });
    (provider as { checkoutState: unknown }).checkoutState = async () => ({ status: 'complete', paid: true, paymentIntent: 'pi_9' });
    expect(await run(c, 'check_payment', {})).toMatchObject({ status: 'paid' });
    expect((await listTasks(c.db, 'lakeside')).map((t) => t.title)).toEqual(['Issue a $100 gift card in ResNexus for Ana Ruiz (+13855550100). Paid online: $100.']);
    const order = await c.db.execute("SELECT status FROM pms_orders WHERE id = 1");
    expect(order.rows[0].status).toBe('paid');
    // The webhook arrives later: nothing runs twice, but it fills in the payment intent, so the refund is matched.
    expect(await handlePaymentEvent(depsOf(c), evt('checkout.session.completed', { id: out.payment.payment_id, metadata: { hotel: 'lakeside' }, payment_intent: 'pi_9' }))).toBe('already recorded');
    expect((await listTasks(c.db, 'lakeside')).length).toBe(1);
    expect(await handlePaymentEvent(depsOf(c), evt('charge.refunded', { id: 'ch_1', metadata: { hotel: 'lakeside' }, payment_intent: 'pi_9', amount_refunded: 10000 }))).toBe('refunded');
  });

  it('resend: the new link is recorded before the old one closes, and nothing is resent once the order was cancelled', async () => {
    const { provider, sessions } = fakeProvider();
    const c = await ctx({ catalog, payments }, { payments: provider });
    const out = await gift(c);
    const first = out.payment.payment_id;
    // Expiring the old link fires its webhook straight away, as Stripe may: it must find the replacement already there.
    let outcome = '';
    const expire = provider.expireCheckout;
    provider.expireCheckout = async (id) => {
      await expire(id);
      outcome = await handlePaymentEvent(depsOf(c), evt('checkout.session.expired', { id, metadata: { hotel: 'lakeside' } }));
    };
    await c.db.execute({ sql: "UPDATE pms_payments SET expires_at = ? WHERE id = ?", args: [new Date(Date.now() + 60_000).toISOString(), first] }); // about to expire
    expect(await run(c, 'resend_payment_link', { payment_id: first })).toMatchObject({ sent: true, same_link: false });
    expect(outcome).toBe('expired (a newer link replaced it)');
    expect((await c.db.execute("SELECT status FROM pms_orders WHERE id = 1")).rows[0].status).toBe('requested');
    // Now the order is cancelled (say staff cancelled it): an expired link isn't resent.
    await c.db.execute("UPDATE pms_orders SET status = 'cancelled' WHERE id = 1");
    const latest = (await listPayments(c.db, 'lakeside'))[0];
    sessions.get(latest.id)!.status = 'expired';
    expect(await run(c, 'resend_payment_link', { payment_id: latest.id })).toMatchObject({ sent: false, action: 'take_message' });
    // If it's paid anyway (an old tab), the team is told to refund or reinstate.
    await c.db.execute({ sql: "UPDATE pms_payments SET status = 'open' WHERE id = ?", args: [latest.id] });
    expect(await handlePaymentEvent(depsOf(c), evt('checkout.session.completed', { id: latest.id, metadata: { hotel: 'lakeside' } }))).toBe('paid');
    expect((await listTasks(c.db, 'lakeside', { type: 'follow_up' }))[0].title).toMatch(/order had been cancelled: refund the payment or reinstate/);
  });

  it('a pet-fee-only link that expires never cancels the booking; cancelling a booking cancels its unpaid extras', async () => {
    fakeResNexus();
    const { provider } = fakeProvider();
    const c = await ctx({ pets, catalog, payments: { ...payments, deposit: 'at_property', unpaid_deposit: 'cancel' }, reservation_changes: { modify: 'self_service', cancel: 'self_service' } }, { payments: provider });
    const booked = await run(c, 'create_reservation', { ...guest, rooms: [{ room_type_id: '11549', adults: 2, pets: 1 }] });
    expect(booked.payment).toMatchObject({ link_sent: true, amount: 50 });
    expect(await handlePaymentEvent(depsOf(c), evt('checkout.session.expired', { id: booked.payment.payment_id, metadata: { hotel: 'lakeside' } }))).toBe('expired: pet fee to collect at the property');
    expect((await pms.findBookings(c.db, 'lakeside', { method: 'caller_id', callerPhone: c.callerPhone }))[0].status).toBe('booked');
    // An extra ordered for the booking, not yet paid, is cancelled with it.
    await run(c, 'request_extra', { item_id: 'late-checkout', guest_name: 'Ana Ruiz', phone: '+13855550100', confirmation: '2001' });
    await run(c, 'cancel_reservation', { method: 'caller_id', booking: '2001', confirm: true });
    expect((await c.db.execute("SELECT status FROM pms_orders WHERE confirmation = '2001'")).rows.map((r) => r.status)).toEqual(['cancelled']);
    const second = await run(c, 'create_reservation', { ...guest, arrival: '2027-01-20', departure: '2027-01-22', rooms: [{ room_type_id: '11549', adults: 2, pets: 1 }] });
    await handlePaymentEvent(depsOf(c), evt('checkout.session.completed', { id: second.payment.payment_id, metadata: { hotel: 'lakeside' }, payment_intent: 'pi_2' }));
    await run(c, 'cancel_reservation', { method: 'caller_id', booking: second.confirmation_numbers[0], confirm: true });
    expect((await listTasks(c.db, 'lakeside', { type: 'follow_up', status: 'open' })).map((t) => t.title)).toContain(`Booking #${second.confirmation_numbers[0]} was cancelled; $50 was paid online for the pet fee for booking #${second.confirmation_numbers[0]}: refund what the cancellation terms give back.`);
  });

  it('an extra’s job shows what the guest paid', async () => {
    const promotions = [{ id: 'p', name: 'Sale', from: '2027-01-01', to: '2027-01-31', description: 'x', percent: 20, applies_to: ['extras'] }];
    const c = await ctx({ catalog, promotions });
    await run(c, 'request_extra', { item_id: 'late-checkout', guest_name: 'Ana Ruiz', phone: '+13855550100', confirmation: '2001' });
    expect((await listTasks(c.db, 'lakeside'))[0].title).toContain('($35)'); // not by link: no promotion, full price
  });
});
