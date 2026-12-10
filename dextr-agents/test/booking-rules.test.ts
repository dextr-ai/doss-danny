import { describe, expect, it } from 'vitest';
import { explainConfig, RulesSchema } from '../src/hotelkit/configs/index.js';
import * as R from '../src/hotelkit/rules.js';

const ctx = { room: (id: string) => id };

describe('cancellation tiers', () => {
  const rules = RulesSchema.parse({
    cancellation: { base: { deadline_days: 7, fee: 35 }, tiers: [{ min_days_before: 60, outcome: 'refund' }, { min_days_before: 14, outcome: 'credit' }, { min_days_before: 0, outcome: 'none' }] },
  });
  it('picks the tier by days before arrival', () => {
    expect(R.cancellationTermsFor(rules, '1', 70)).toEqual({ outcome: 'refund', fee: 0, days_before: 70 });
    expect(R.cancellationTermsFor(rules, '1', -1)).toEqual({ outcome: 'none', fee: 0, days_before: -1 }); // after arrival
    expect(R.cancellationTermsFor(rules, '1', 60)?.outcome).toBe('refund');
    expect(R.cancellationTermsFor(rules, '1', 30)?.outcome).toBe('credit');
    expect(R.cancellationTermsFor(rules, '1', 5)?.outcome).toBe('none');
  });
  it('explains the tiers, and falls back to deadline + fee without them', () => {
    expect(explainConfig(rules, 'cancellation', ctx)).toBe('- 60+ days before arrival: full refund.\n- 14–59 days before arrival: credit for a future stay, no refund.\n- 0–13 days before arrival: no refund or credit.');
    const simple = RulesSchema.parse({ cancellation: { base: { deadline_days: 7, fee: 35 } } });
    expect(R.cancellationTermsFor(simple, '1', 8)).toEqual({ outcome: 'refund', fee: 35, days_before: 8 });
    expect(R.cancellationTermsFor(simple, '1', 3)?.outcome).toBe('none');
  });
  it('requires a last-minute tier and distinct tiers', () => {
    expect(RulesSchema.safeParse({ cancellation: { base: { deadline_days: 7 }, tiers: [{ min_days_before: 14, outcome: 'refund' }] } }).success).toBe(false);
    expect(RulesSchema.safeParse({ cancellation: { base: { deadline_days: 7 }, tiers: [{ min_days_before: 0, outcome: 'none' }, { min_days_before: 0, outcome: 'credit' }] } }).success).toBe(false);
  });
});

describe('occupancy', () => {
  it('applies hotel limits and room capacity', () => {
    const rules = RulesSchema.parse({ occupancy: { children_allowed: false, child_age_max: 16, max_adults_per_room: 2 } });
    expect(R.occupancyProblem(rules, { adults: 2, children: 1 })).toMatch(/children aren’t allowed/);
    expect(R.occupancyProblem(rules, { adults: 3, children: 0 })).toBe('at most 2 adults per room');
    expect(R.occupancyProblem(RulesSchema.parse({}), { adults: 2, children: 1 }, { per_unit_capacity: 2 })).toBe('sleeps 2');
    expect(R.occupancyProblem(RulesSchema.parse({}), { adults: 2, children: 1 }, { per_unit_capacity: 4, max_children: 0 })).toBe('no children in this room type');
    expect(R.occupancyProblem(RulesSchema.parse({}), { adults: 2, children: 1 }, { per_unit_capacity: 4, max_children: 2 })).toBeNull();
  });
});

describe('finding and changing bookings', () => {
  it('lookup methods and last-name rule', () => {
    const d = RulesSchema.parse({});
    expect(R.lookupPolicy(d, 'caller_id')).toEqual({ allowed: true, needs_last_name: false });
    expect(R.lookupPolicy(d, 'last4')).toEqual({ allowed: true, needs_last_name: true });
    const strict = RulesSchema.parse({ reservation_lookup: { methods: ['confirmation'], verify_last_name: 'always' } });
    expect(R.lookupPolicy(strict, 'caller_id').allowed).toBe(false);
    expect(R.lookupPolicy(strict, 'confirmation')).toEqual({ allowed: true, needs_last_name: true });
  });
  it('changes are self-service only when set, and only far enough ahead', () => {
    expect(R.changeMode(RulesSchema.parse({}), 'cancel', 30)).toBe('take_message');
    const r = RulesSchema.parse({ reservation_changes: { modify: 'self_service', cancel: 'self_service', cancel_min_days_before: 2 } });
    expect(R.changeMode(r, 'modify', 0)).toBe('self_service');
    expect(R.changeMode(r, 'cancel', 1)).toBe('take_message');
    expect(R.changeMode(r, 'cancel', 2)).toBe('self_service');
  });
});

describe('live transfer', () => {
  const rules = RulesSchema.parse({
    transfer: {
      situations: [{ id: 'gift_cards', when: 'Help buying gift cards' }],
      rules: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri'], start: '09:00', end: '18:00', phone: '+13854039348' }],
      blackout_dates: ['2027-01-01'],
    },
  });
  it('transfers only for listed situations, in hours, not on blackout dates', () => {
    expect(R.weekdayOf('2027-01-04')).toBe('mon');
    expect(R.transferDecision(rules, 'gift_cards', '2027-01-04', '10:30')).toEqual({ transfer: true, phone: '+13854039348' });
    expect(R.transferDecision(rules, 'gift_cards', '2027-01-04', '18:00').transfer).toBe(false);
    expect(R.transferDecision(rules, 'gift_cards', '2027-01-02', '10:30').transfer).toBe(false); // Saturday
    expect(R.transferDecision(rules, 'gift_cards', '2027-01-01', '10:30')).toEqual({ transfer: false, reason: 'no transfers today' });
    expect(R.transferDecision(rules, 'complaint', '2027-01-04', '10:30').transfer).toBe(false);
    expect(R.transferDecision(RulesSchema.parse({}), 'gift_cards', '2027-01-04', '10:30')).toEqual({ transfer: false, reason: 'live transfer is off' });
  });
  it('runs a window that ends before it starts overnight, on the days it starts', () => {
    const night = RulesSchema.parse({ transfer: { situations: [{ id: 'urgent', when: 'x' }], rules: [{ days: ['fri'], start: '22:00', end: '06:00', phone: '+13854039348' }] } });
    expect(R.transferDecision(night, 'urgent', '2027-01-08', '23:30').transfer).toBe(true); // Friday night
    expect(R.transferDecision(night, 'urgent', '2027-01-09', '02:00').transfer).toBe(true); // early Saturday, Friday's window
    expect(R.transferDecision(night, 'urgent', '2027-01-09', '23:30').transfer).toBe(false); // Saturday night
    expect(R.transferDecision(night, 'urgent', '2027-01-08', '02:00').transfer).toBe(false); // early Friday is Thursday's night
    expect(R.transferDecision(night, 'urgent', '2027-01-08', '12:00').transfer).toBe(false);
    const fridayOff = RulesSchema.parse({ transfer: { situations: [{ id: 'urgent', when: 'x' }], rules: [{ days: ['fri'], start: '22:00', end: '06:00', phone: '+13854039348' }], blackout_dates: ['2027-01-08'] } });
    expect(R.transferDecision(fridayOff, 'urgent', '2027-01-09', '02:00').transfer).toBe(false); // the blacked-out Friday's night
    expect(RulesSchema.safeParse({ transfer: { situations: [{ id: 'x', when: 'x' }], rules: [{ start: '09:00', end: '09:00', phone: '+13854039348' }] } }).success).toBe(false);
  });
  it('names who answers when the rule has a name', () => {
    const named = RulesSchema.parse({ transfer: { situations: [{ id: 'x', when: 'x' }], rules: [{ start: '08:00', end: '14:00', phone: '+13855550101', name: 'Sarah' }, { start: '14:00', end: '20:00', phone: '+13855550102' }] } });
    expect(R.transferDecision(named, 'x', '2027-01-04', '09:00')).toEqual({ transfer: true, phone: '+13855550101', name: 'Sarah' });
    expect(R.transferDecision(named, 'x', '2027-01-04', '15:00')).toEqual({ transfer: true, phone: '+13855550102' });
    expect(explainConfig(named, 'transfer', ctx)).toContain('to Sarah at +13855550101');
  });
  it('refuses badly written numbers and times', () => {
    expect(RulesSchema.safeParse({ transfer: { situations: [{ id: 'x', when: 'x' }], rules: [{ start: '9am', end: '18:00', phone: '+1385' }] } }).success).toBe(false);
  });
});

describe('promotions', () => {
  const rules = RulesSchema.parse({
    promotions: [
      { id: 'gift-card-sale', name: 'Holiday gift card sale', from: '2026-11-23', to: '2026-12-24', description: 'Gift cards at a discount', tiers: [{ until: '2026-11-30', percent: 25, code: 'BF25' }, { until: '2026-12-24', percent: 15, code: 'HOLIDAY15' }], mention: 'proactively' },
    ],
  });
  it('is shown only while it runs, with the tier that applies today', () => {
    expect(R.activePromotions(rules, '2026-11-22')).toEqual([]);
    expect(R.activePromotions(rules, '2026-11-25')[0].current).toEqual({ percent: 25, code: 'BF25', until: '2026-11-30' });
    expect(R.activePromotions(rules, '2026-12-10')[0].current).toEqual({ percent: 15, code: 'HOLIDAY15', until: '2026-12-24' });
    expect(R.activePromotions(rules, '2026-12-25')).toEqual([]);
  });
});

describe('alternative dates', () => {
  const calendars = [
    { unit_group_id: 1, data: [{ start_date: '2027-01-10', end_date: '2027-01-12', available_units: 0 }, { start_date: '2027-01-13', end_date: '2027-01-20', available_units: 2 }] },
    { unit_group_id: 2, data: [{ start_date: '2027-01-10', end_date: '2027-01-20', available_units: 0 }] },
  ];
  it('finds the first free runs of nights for eligible rooms', () => {
    expect(R.freeWindows(calendars, { from: '2027-01-10', days: 10, nights: 2, rooms: 1, groups: ['1', '2'] })).toEqual([
      { arrival: '2027-01-13', departure: '2027-01-15', room_type_ids: ['1'] },
      { arrival: '2027-01-14', departure: '2027-01-16', room_type_ids: ['1'] },
      { arrival: '2027-01-15', departure: '2027-01-17', room_type_ids: ['1'] },
    ]);
    expect(R.freeWindows(calendars, { from: '2027-01-10', days: 10, nights: 2, rooms: 3, groups: ['1', '2'] })).toEqual([]);
    expect(R.freeWindows(calendars, { from: '2027-01-10', days: 10, nights: 2, rooms: 1, groups: ['2'] })).toEqual([]);
  });
  it('min_stay says what to do below the minimum', () => {
    const r = RulesSchema.parse({ min_stay: { default_nights: 2, below_minimum: 'take_message' } });
    expect(R.checkStay(r, '2027-01-10', '2027-01-11', '2027-01-01')).toMatchObject({ code: 'min_stay', action: 'take_message' });
  });
});

describe('minimum stay by arrival weekday', () => {
  const rules = RulesSchema.parse({
    min_stay: {
      default_nights: 1,
      below_minimum: 'take_message',
      ranges: [{ from: '2026-12-24', to: '2026-12-31', nights: 3 }],
      weekdays: [{ days: ['fri'], nights: 2, below_minimum: 'refuse' }],
    },
  });
  it('applies the longest minimum, each with its own action', () => {
    expect(R.minStayFor(rules, '2027-01-08')).toMatchObject({ nights: 2, action: 'refuse' }); // a Friday
    expect(R.minStayFor(rules, '2027-01-09')).toMatchObject({ nights: 1, action: 'take_message' }); // Saturday
    expect(R.minStayFor(rules, '2026-12-25')).toMatchObject({ nights: 3, action: 'take_message' }); // a Friday in the holiday range
    expect(R.checkStay(rules, '2027-01-08', '2027-01-09', '2027-01-01')).toMatchObject({ code: 'min_stay', action: 'refuse', min_nights: 2 });
    expect(R.checkStay(rules, '2027-01-08', '2027-01-10', '2027-01-01')).toBeNull();
  });
  it('explains it in plain words', () => {
    expect(explainConfig(rules, 'min_stay', ctx)).toContain('Arrivals on Friday: at least 2 nights; for a shorter stay Danny explains and offers Friday to Sunday.');
  });
});
