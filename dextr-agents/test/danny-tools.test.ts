import { afterEach, describe, expect, it, vi } from 'vitest';
import { runTool, type ToolCtx } from '../src/danny/tools.js';
import { RulesSchema } from '../src/hotelkit/configs/index.js';
import { HotelSchema, type HotelBundle } from '../src/hotelkit/schema.js';
import * as pms from '../src/dextr-pms/store.js';
import { freshDb } from './helpers.js';

// Danny's tools against a fake ResNexus (and a fake Vapi call-control endpoint), driven by config.

type Call = { host: string; endpoint: string; query: URLSearchParams; body?: Record<string, unknown> };
const calls: Call[] = [];
const ROOMS = {
  '11549': { unit_group_id: 11549, unit_group_name: 'Suite', rate: 300, taxes: 30, fees: 20, amountCharged: 0, rate_for_date_list: [] },
  '11550': { unit_group_id: 11550, unit_group_name: 'King', rate: 200, taxes: 20, fees: 10, amountCharged: 0, rate_for_date_list: [] },
};
type Fake = { units?: Record<string, number>; failAddOn?: number; timeoutAddOn?: number; gatewayErrorOn?: number; cancel?: 'ok' | 'not_found' | 'down'; calendarFree?: string[]; searchOpen?: (firstNight: string, lastNight: string) => boolean };

function fake(f: Fake = {}) {
  calls.length = 0;
  let adds = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      const endpoint = u.pathname.split('/').pop()!;
      calls.push({ host: u.host, endpoint, query: u.searchParams, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const reply = (j: unknown, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(j), json: async () => j }) as unknown as Response;
      if (u.host === 'control.vapi.test') return reply({ ok: true });
      const units = f.units ?? { '11549': 2, '11550': 3 };
      if (endpoint === 'getAllAvailability') {
        const adults = Number(u.searchParams.get('num_adults'));
        if (f.searchOpen && !f.searchOpen(u.searchParams.get('start_date')!, u.searchParams.get('end_date')!)) return reply({ groups: [] });
        if (f.searchOpen) return reply({ groups: Object.entries(ROOMS).filter(([id]) => id === '11549' || adults <= 2).map(([, g]) => ({ ...g, number_of_units_available: 2 })) });
        return reply({ groups: Object.entries(ROOMS).filter(([id]) => units[id] > 0 && (id === '11549' || adults <= 2)).map(([id, g]) => ({ ...g, number_of_units_available: units[id] })) });
      }
      if (endpoint === 'getunitgroups') return reply({ unit_groups: Object.values(ROOMS).map((g) => ({ unit_group_id: g.unit_group_id, name: g.unit_group_name, description: '', number_of_units: 3, per_unit_capacity: g.unit_group_id === 11549 ? 4 : 2, max_children: 2, unit_type: 'ROOM' })) });
      if (endpoint === 'getcalendar') {
        const free = new Set(f.calendarFree ?? []);
        return reply({ calendars: Object.keys(ROOMS).map((id) => ({ unit_group_id: Number(id), data: [...Array(40)].map((_, i) => { const d = new Date(Date.UTC(2027, 0, 10 + i)).toISOString().slice(0, 10); return { start_date: d, end_date: d, available_units: free.has(d) ? 2 : 0 }; }) })) });
      }
      if (endpoint === 'getquote') return reply({ available: 'Y', base_rate: 300, taxes: 30, fees: 20 });
      if (endpoint === 'cancelreservation' && f.cancel === 'down') throw new TypeError('fetch failed');
      if (endpoint === 'cancelreservation' && f.cancel === 'not_found') return reply({ response_errors: ['Reservation not found'] });
      if (endpoint === 'addreservation') {
        adds++;
        if (adds === f.timeoutAddOn) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
        if (adds === f.gatewayErrorOn) return reply({ message: 'Gateway Timeout' }, 504);
        return adds === f.failAddOn ? reply({ response_errors: ['No groups are available'] }) : reply({ reservation_id: 1000 + adds, response_errors: [] });
      }
      return reply({ response_errors: [] });
    }),
  );
}
afterEach(() => vi.unstubAllGlobals());

const NOW = new Date('2027-01-05T17:00:00Z'); // 10:00 in Denver, a Tuesday
async function ctx(rules: Record<string, unknown> = {}, extra: Partial<ToolCtx> = {}): Promise<ToolCtx> {
  const all = ['get_rooms_info', 'check_availability', 'create_reservation', 'find_reservation', 'modify_reservation', 'cancel_reservation', 'transfer_to_manager', 'take_message'];
  return {
    bundle: {
      hotel: HotelSchema.parse({ slug: 'lakeside', name: 'Lakeside', timezone: 'America/Denver', rooms: { '11549': 'Suite', '11550': 'King' }, pms: { provider: 'resnexus', business_id: '1', write_enabled: true } }),
      rules: RulesSchema.parse(rules),
      facts: {},
      tools: Object.fromEntries(all.map((t) => [t, { channels: ['voice'] }])),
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
    now: NOW,
    ...extra,
  };
}
const run = async (c: ToolCtx, name: string, args: object) => {
  const r = await runTool(c, name, args);
  if (r.error) throw new Error(r.error);
  return r.result as Record<string, any>;
};

describe('check_availability', () => {
  it('prices one room, and one search per distinct party for several rooms', async () => {
    fake();
    const c = await ctx();
    const one = await run(c, 'check_availability', { arrival: '2027-01-10', departure: '2027-01-12', adults: 2 });
    expect(one.options.map((o: any) => [o.room_type_id, o.base_rate, o.total])).toEqual([['11550', 200, 230], ['11549', 300, 350]]);
    const multi = await run(c, 'check_availability', { arrival: '2027-01-10', departure: '2027-01-12', rooms: [{ adults: 2 }, { adults: 3 }, { adults: 2 }] });
    expect(multi.rooms.map((r: any) => r.options.map((o: any) => o.room_type_id))).toEqual([['11550', '11549'], ['11549'], ['11550', '11549']]);
    expect(calls.filter((x) => x.endpoint === 'getAllAvailability').length).toBe(3); // 1 + 2 distinct parties
  });

  it('suggests other dates when nothing is free, each checked with a real search', async () => {
    const free = ['2027-01-14', '2027-01-15', '2027-01-16'];
    // The calendar says 14–16 are free, but the PMS refuses a stay starting on the 15th.
    fake({ calendarFree: free, searchOpen: (first, last) => free.includes(first) && free.includes(last) && first !== '2027-01-15' });
    const out = await run(await ctx(), 'check_availability', { arrival: '2027-01-10', departure: '2027-01-12', adults: 2 });
    expect(out.available).toBe(false);
    expect(out.alternatives.map((w: any) => `${w.arrival}→${w.departure}`)).toEqual(['2027-01-14→2027-01-16']);
    expect(out.alternatives[0].rooms).toEqual(['King', 'Suite']);
    expect(out.longer_stay).toBeUndefined();
  });

  it('offers a longer stay when the PMS needs more nights for that arrival', async () => {
    // Like "Friday arrivals need two nights": one night from the 15th is refused, two are fine.
    fake({ calendarFree: ['2027-01-15', '2027-01-16', '2027-01-17'], searchOpen: (first, last) => first >= '2027-01-15' && last > first });
    const out = await run(await ctx(), 'check_availability', { arrival: '2027-01-15', departure: '2027-01-16', adults: 2 });
    expect(out).toMatchObject({ available: false, longer_stay: { arrival: '2027-01-15', departure: '2027-01-17', nights: 2 } });
    expect(out.alternatives?.some((w: any) => w.arrival === '2027-01-15')).toBeFalsy(); // never the refused arrival again
  });

  it('says a weekday minimum up front, with the longer stay already checked', async () => {
    fake();
    const c = await ctx({ min_stay: { weekdays: [{ days: ['fri'], nights: 2 }] } });
    const out = await run(c, 'check_availability', { arrival: '2027-01-08', departure: '2027-01-09', adults: 2 }); // a Friday
    expect(out).toMatchObject({ available: false, reason: expect.stringMatching(/2 nights/), longer_stay: { arrival: '2027-01-08', departure: '2027-01-10', nights: 2 } });
    expect(await run(c, 'create_reservation', { arrival: '2027-01-08', departure: '2027-01-09', first_name: 'A', last_name: 'B', phone: '+13855550100', rooms: [{ room_type_id: '11549', adults: 2 }] })).toMatchObject({ booked: false });
  });

  it('writes the words for each price, so Danny never does the arithmetic', async () => {
    fake();
    const nightly = await run(await ctx({ price_quoting: { style: 'base_plus_taxes' } }), 'check_availability', { arrival: '2027-01-10', departure: '2027-01-12', adults: 2 });
    expect(nightly.options[0]).toMatchObject({ price_to_say: '$100 a night, plus taxes and fees', total_to_say: '$230 in total for 2 nights, with taxes and fees' });
    const total = await run(await ctx(), 'check_availability', { arrival: '2027-01-10', departure: '2027-01-12', adults: 2 });
    expect(total.options[0].price_to_say).toBe('$230 in total for 2 nights, with taxes and fees');
  });

  it('applies who-can-stay and minimum-stay settings', async () => {
    fake();
    expect(await run(await ctx({ occupancy: { children_allowed: false, child_age_max: 16 } }), 'check_availability', { arrival: '2027-01-10', departure: '2027-01-12', adults: 2, children: 1 })).toMatchObject({ available: false, reason: expect.stringMatching(/children/) });
    expect(await run(await ctx({ min_stay: { default_nights: 2, below_minimum: 'take_message' } }), 'check_availability', { arrival: '2027-01-10', departure: '2027-01-11', adults: 2 })).toMatchObject({ available: false, action: 'take_message' });
  });
});

describe('create_reservation', () => {
  const guest = { arrival: '2027-01-10', departure: '2027-01-12', first_name: 'Ana', last_name: 'Ruiz', phone: '+13855550100' };
  it('books several rooms together, one reservation each, in one ledger group', async () => {
    fake();
    const c = await ctx();
    const out = await run(c, 'create_reservation', { ...guest, rooms: [{ room_type_id: '11549', adults: 3 }, { room_type_id: '11550', adults: 2 }] });
    expect(out).toMatchObject({ booked: true, confirmation_numbers: ['1001', '1002'] });
    const rows = await pms.findBookings(c.db, 'lakeside', { method: 'caller_id', callerPhone: c.callerPhone });
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.group_id)).size).toBe(1);
    expect(rows[0].group_id).toBeTruthy();
  });

  it('undoes the rooms already booked when a later one fails', async () => {
    fake({ failAddOn: 2 });
    const c = await ctx();
    const out = await run(c, 'create_reservation', { ...guest, rooms: [{ room_type_id: '11549', adults: 2 }, { room_type_id: '11550', adults: 2 }] });
    expect(out).toMatchObject({ booked: false });
    expect(calls.filter((x) => x.endpoint === 'cancelreservation')).toHaveLength(1);
    expect(await pms.findBookings(c.db, 'lakeside', { method: 'caller_id', callerPhone: c.callerPhone })).toHaveLength(0);
  });
});

describe('create_reservation when ResNexus doesn’t answer', () => {
  const guest = { arrival: '2027-01-10', departure: '2027-01-12', first_name: 'Ana', last_name: 'Ruiz', phone: '+13855550100' };
  const two = [{ room_type_id: '11549', adults: 2 }, { room_type_id: '11550', adults: 2 }];
  it('undoes a room whose booking timed out too, since it may have been made', async () => {
    fake({ timeoutAddOn: 1, cancel: 'ok' });
    const out = await run(await ctx(), 'create_reservation', { ...guest, rooms: two.slice(0, 1) });
    expect(out).toMatchObject({ booked: false });
    expect(calls.filter((x) => x.endpoint === 'cancelreservation')).toHaveLength(1);
  });
  it('says it isn’t sure (take a message, don’t retry) when the timed-out room can’t be checked', async () => {
    fake({ timeoutAddOn: 1, cancel: 'down' });
    expect(await run(await ctx(), 'create_reservation', { ...guest, rooms: two.slice(0, 1) })).toMatchObject({ booked: false, action: 'take_message', reason: expect.stringMatching(/not clear/) });
  });
  it('records rooms it couldn’t undo in the ledger, so the team and find/cancel can reach them', async () => {
    fake({ timeoutAddOn: 2, cancel: 'down' });
    const c = await ctx();
    expect(await run(c, 'create_reservation', { ...guest, rooms: two })).toMatchObject({ booked: false, action: 'take_message', reason: expect.stringMatching(/1001/) });
    const rows = await pms.findBookings(c.db, 'lakeside', { method: 'caller_id', callerPhone: c.callerPhone });
    expect(rows.map((r) => [r.confirmation, r.status, r.adults, r.room])).toEqual([['1001', 'orphaned', 2, 'Suite']]);
    // The guest was told it didn't go through: Danny explains and takes a message, never changes or cancels it.
    expect((await run(c, 'find_reservation', { method: 'caller_id' })).bookings[0].note).toMatch(/didn’t complete/);
    expect(await run(c, 'cancel_reservation', { method: 'caller_id', booking: '1001' })).toMatchObject({ action: 'take_message' });
    expect(await run(c, 'modify_reservation', { method: 'caller_id', booking: '1001', departure: '2027-01-13' })).toMatchObject({ action: 'take_message' });
  });
  it('treats a gateway error (5xx) like no answer: it may have booked, so undo and don’t claim nothing was booked', async () => {
    fake({ gatewayErrorOn: 1, cancel: 'down' });
    expect(await run(await ctx(), 'create_reservation', { ...guest, rooms: two.slice(0, 1) })).toMatchObject({ booked: false, action: 'take_message' });
    expect(calls.filter((x) => x.endpoint === 'cancelreservation')).toHaveLength(1);
  });
});

describe('finding, changing and cancelling', () => {
  async function booked(rules: Record<string, unknown> = {}, arrival = '2027-01-10', pets = 0) {
    fake();
    const c = await ctx(rules);
    await c.db.execute(pms.bookingStatement({ hotel: 'lakeside', externalId: 'DX1', confirmation: '555', guestName: 'Ana Ruiz', phone: '+18015554321', details: { room_type_id: '11549', room_name: 'Suite', arrival, departure: '2027-03-01', adults: 2, children: 0, pets, first_name: 'Ana', last_name: 'Ruiz', phone: '+18015554321' }, callerPhone: '+13855550100', total: 400 }));
    return c;
  }
  const byCaller = { method: 'caller_id' };

  it('finds by caller ID; last 4 needs the last name; methods follow the setting', async () => {
    const c = await booked();
    expect((await run(c, 'find_reservation', byCaller)).bookings[0]).toMatchObject({ confirmation: '555', room: 'Suite' });
    expect(await run(c, 'find_reservation', { method: 'last4', last4: '4321' })).toMatchObject({ found: false, needs: 'last_name' });
    expect((await run(c, 'find_reservation', { method: 'last4', last4: '4321', last_name: 'Ruiz' })).found).toBe(true);
    expect((await run(c, 'find_reservation', { method: 'last4', last4: '4321', last_name: 'Smith' })).found).toBe(false);
    const strict = await booked({ reservation_lookup: { methods: ['confirmation'], verify_last_name: 'always' } });
    expect((await run(strict, 'find_reservation', byCaller)).reason).toMatch(/Use: confirmation/);
  });

  it('modifies only when the hotel lets Danny, otherwise a message', async () => {
    expect(await run(await booked(), 'modify_reservation', { ...byCaller, booking: '555', departure: '2027-03-02' })).toMatchObject({ modified: false, action: 'take_message' });
    const c = await booked({ reservation_changes: { modify: 'self_service', cancel: 'take_message' } });
    const out = await run(c, 'modify_reservation', { ...byCaller, booking: '555', departure: '2027-03-02' });
    expect(out).toMatchObject({ modified: true, departure: '2027-03-02', new_total: 350 });
    expect(await run(c, 'modify_reservation', { ...byCaller, booking: '999', departure: '2027-03-02' })).toMatchObject({ found: false });
  });

  it('hands a stay that has already started to the team, for changes and cancelling', async () => {
    const rules = { cancellation: { base: { deadline_days: 7 }, tiers: [{ min_days_before: 7, outcome: 'refund' }, { min_days_before: 0, outcome: 'none' }] }, reservation_changes: { modify: 'self_service', cancel: 'self_service' } };
    const c = await booked(rules, '2027-01-03'); // today is 2027-01-05
    expect(await run(c, 'cancel_reservation', { ...byCaller, booking: '555' })).toMatchObject({ cancelled: false, action: 'take_message' });
    expect(await run(c, 'modify_reservation', { ...byCaller, booking: '555', departure: '2027-03-03' })).toMatchObject({ modified: false, action: 'take_message' });
  });

  it('checks pets against the new room, and recalculates the pet fee and discount', async () => {
    const pets = { base: { allowed: false }, overrides: [{ unit_groups: [11549], allowed: true, max_per_room: 2, fee: { amount: 50, per: 'pet_per_night' } }] };
    const rules = { pets, reservation_changes: { modify: 'self_service', cancel: 'self_service' }, length_of_stay_discount: { rules: [{ min_nights: 7, percent: 10 }] } };
    const c = await booked(rules, '2027-02-20', 1);
    expect(await run(c, 'modify_reservation', { ...byCaller, booking: '555', room_type_id: '11550' })).toMatchObject({ modified: false, reason: expect.stringMatching(/Not possible/) });
    const out = await run(c, 'modify_reservation', { ...byCaller, booking: '555', departure: '2027-02-23' });
    expect(out).toMatchObject({ modified: true, pet_fee_due_at_property: 150, new_total: 500 });
    const longer = await run(c, 'modify_reservation', { ...byCaller, booking: '555', departure: '2027-02-27' });
    expect(longer).toMatchObject({ modified: true, pet_fee_due_at_property: 350, stay_discount: 30 });
    const charges = await c.db.execute("SELECT type, amount, status FROM pms_charges WHERE external_id = 'DX1' AND status = 'to_collect' ORDER BY type");
    expect(charges.rows.map((r) => [r.type, r.amount])).toEqual([['pet_fee', 350], ['stay_discount', -30]]);
    // Staff collect the pet fee; a later change only asks for the difference.
    await c.db.execute("UPDATE pms_charges SET status = 'collected' WHERE external_id = 'DX1' AND type = 'pet_fee' AND status = 'to_collect'");
    await run(c, 'modify_reservation', { ...byCaller, booking: '555', departure: '2027-02-28' });
    const after = await c.db.execute("SELECT type, amount FROM pms_charges WHERE external_id = 'DX1' AND status = 'to_collect' AND type = 'pet_fee'");
    expect(after.rows.map((r) => r.amount)).toEqual([50]);
  });

  it('works out the cancellation tier from today, explains first, cancels only when confirmed', async () => {
    const tiers = { base: { deadline_days: 7 }, tiers: [{ min_days_before: 60, outcome: 'refund' }, { min_days_before: 14, outcome: 'credit' }, { min_days_before: 0, outcome: 'none' }] };
    const rules = { cancellation: tiers, reservation_changes: { modify: 'take_message', cancel: 'self_service' } };
    for (const [arrival, outcome] of [['2027-03-16', 'refund'], ['2027-02-04', 'credit'], ['2027-01-10', 'none']] as const) {
      const c = await booked(rules, arrival);
      const terms = await run(c, 'cancel_reservation', { ...byCaller, booking: '555' });
      expect(terms).toMatchObject({ cancelled: false, terms: { outcome } });
      expect(calls.some((x) => x.endpoint === 'cancelreservation')).toBe(false);
    }
    const c = await booked(rules, '2027-02-04');
    expect(await run(c, 'cancel_reservation', { ...byCaller, booking: '555', confirm: true, reason: 'plans changed' })).toMatchObject({ cancelled: true, terms: { outcome: 'credit', days_before_arrival: 30 } });
    expect((await pms.ledgerBooking(c.db, 'lakeside', 'DX1'))?.status).toBe('cancelled');
    expect(await run(await booked({ cancellation: tiers }, '2027-02-04'), 'cancel_reservation', { ...byCaller, booking: '555', confirm: true })).toMatchObject({ cancelled: false, action: 'take_message' });
  });
});

describe('cancellation terms quoted at booking', () => {
  it('come from the tiers when set, the same ones cancel_reservation enforces', async () => {
    fake();
    const c = await ctx({ cancellation: { base: { deadline_days: 7, fee: 35, text: 'Cancel 7 days ahead for a refund.' }, tiers: [{ min_days_before: 30, outcome: 'refund', fee: 35 }, { min_days_before: 7, outcome: 'credit' }, { min_days_before: 0, outcome: 'none' }] } });
    const out = await run(c, 'check_availability', { arrival: '2027-01-10', departure: '2027-01-12', adults: 2 });
    expect(out.options[0].cancellation.text).toMatch(/30\+ days.*refund.*7–29 days.*credit/);
    expect(out.options[0].cancellation.text).not.toMatch(/Cancel 7 days ahead/);
  });
});

describe('transfer_to_manager', () => {
  const transfer = { transfer: { situations: [{ id: 'gift_cards', when: 'Gift card purchases' }], rules: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri'], start: '09:00', end: '17:00', phone: '+13854039348' }] } };
  it('puts the call through in hours, via Vapi call control', async () => {
    fake();
    const c = await ctx(transfer, { controlUrl: 'https://control.vapi.test/call-1' });
    expect(await run(c, 'transfer_to_manager', { situation: 'gift_cards', reason: 'Wants to buy a gift card' })).toEqual({ transferred: true });
    const post = calls.find((x) => x.host === 'control.vapi.test')!;
    expect(post.endpoint).toBe('control');
    expect(post.body).toMatchObject({ type: 'transfer', destination: { type: 'number', number: '+13854039348', transferPlan: { mode: 'warm-transfer-experimental', fallbackPlan: { endCallEnabled: false } } } });
  });
  it('takes a message out of hours, for other situations, or off a phone call', async () => {
    fake();
    const evening = await ctx(transfer, { controlUrl: 'https://control.vapi.test/call-1', now: new Date('2027-01-06T02:00:00Z') });
    expect(await run(evening, 'transfer_to_manager', { situation: 'gift_cards', reason: 'x' })).toMatchObject({ transferred: false });
    expect(await run(await ctx(transfer, { controlUrl: 'https://control.vapi.test/c' }), 'transfer_to_manager', { situation: 'complaint', reason: 'x' })).toMatchObject({ transferred: false });
    expect(await run(await ctx(transfer), 'transfer_to_manager', { situation: 'gift_cards', reason: 'x' })).toMatchObject({ transferred: false });
    expect(calls.some((x) => x.host === 'control.vapi.test')).toBe(false);
  });
  it('records a transfer as requested, not as answered', async () => {
    fake();
    const c = await ctx(transfer, { controlUrl: 'https://control.vapi.test/call-1' });
    await run(c, 'transfer_to_manager', { situation: 'gift_cards', reason: 'Wants a gift card' });
    const msg = await c.db.execute('SELECT * FROM messages');
    expect(JSON.stringify(msg.rows)).toMatch(/Live transfer requested/);
  });
});

describe('instructions generated from settings', () => {
  it('adds transfer situations, price style and running offers to the prompt only when set and switched on', async () => {
    const { buildSystemPrompt } = await import('../src/hotelkit/prompt.js');
    const c = await ctx({
      transfer: { situations: [{ id: 'gift_cards', when: 'Gift card purchases' }], rules: [{ start: '09:00', end: '17:00', phone: '+13854039348' }] },
      price_quoting: { style: 'base_plus_taxes' },
      promotions: [{ id: 'sale', name: 'Winter sale', from: '2027-01-01', to: '2027-01-31', description: 'Gift cards', tiers: [{ until: '2027-01-15', percent: 20 }], mention: 'proactively' }],
      escalation: { situations: [{ when: 'Wedding blocks', action: 'transfer' }] },
    });
    const p = buildSystemPrompt(c.bundle, 'voice');
    expect(p).toContain('- gift_cards: Gift card purchases');
    expect(p).toContain('Quote the nightly rate');
    expect(p).toContain('Winter sale, from 2027-01-01 to 2027-01-31');
    expect(p).toContain('Wedding blocks: offer to put them through to the team (call transfer_to_manager');
    const off = { ...c.bundle, tools: { take_message: { channels: ['voice' as const] } } };
    const q = buildSystemPrompt(off, 'voice');
    expect(q).not.toContain('transfer_to_manager');
    expect(q).toContain('Wedding blocks: tell the guest you will connect them with the manager and take a message');
  });
});
