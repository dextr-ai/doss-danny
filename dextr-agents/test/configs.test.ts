import { describe, expect, it } from 'vitest';
import { CONFIG_TYPES, explainConfig, RulesSchema } from '../src/hotelkit/configs/index.js';
import * as R from '../src/hotelkit/rules.js';

const ctx = { room: (id: string) => ({ '1': 'Suite', '2': 'Cabin' })[id] ?? `room type ${id}` };

describe('config registry', () => {
  it('has one schema entry per config type, and refuses unknown keys', () => {
    expect(Object.keys(RulesSchema.shape).sort()).toEqual(CONFIG_TYPES.map((t) => t.key).sort());
    expect(RulesSchema.safeParse({ pet_policy: {} }).success).toBe(false);
  });

  it('explains settings in plain language with room names', () => {
    const rules = RulesSchema.parse({
      pets: { base: { allowed: false }, overrides: [{ unit_groups: [1], allowed: true, max_per_room: 2, fee: { amount: 50, per: 'pet_per_night' } }] },
      length_of_stay_discount: { rules: [{ min_nights: 7, percent: 15 }, { min_nights: 4, max_nights: 6, percent: 10, unit_groups: [2] }] },
    });
    expect(explainConfig(rules, 'pets', ctx)).toBe('- Suite: up to 2 pets, $50 per pet per night.\n- All other rooms: no pets.');
    expect(explainConfig(rules, 'length_of_stay_discount', ctx)).toContain('4 to 6 nights: 10% off the room rate, Cabin only.');
    expect(explainConfig(rules, 'deposit', ctx)).toBeUndefined();
  });

  it('says a date repeated in consecutive years once, as every year', () => {
    const transfer = (blackout_dates: string[]) =>
      explainConfig(RulesSchema.parse({ transfer: { situations: [{ id: 'x', when: 'X' }], rules: [{ start: '09:00', end: '18:00', phone: '+13855550123' }], blackout_dates } }), 'transfer', ctx);
    expect(transfer(['2026-12-25', '2027-12-25', '2028-12-25'])).toContain('- Never on December 25, every year through 2028.');
    expect(transfer(['2026-12-25', '2028-12-25', '2026-07-04'])).toContain('- Never on December 25, 2026, December 25, 2028 and July 4, 2026.');
    const range = (from: string, to: string) => ({ from, to, nights: 2, note: 'Holiday week' });
    const minStay = (ranges: object[]) => explainConfig(RulesSchema.parse({ min_stay: { ranges } }), 'min_stay', ctx);
    expect(minStay([range('2026-12-24', '2026-12-31'), range('2027-12-24', '2027-12-31')])).toContain('- Arrivals December 24 to December 31, every year through 2027 (Holiday week): at least 2 nights.');
    expect(minStay([range('2026-12-24', '2026-12-31')])).toContain('- Arrivals December 24, 2026 to December 31, 2026 (Holiday week): at least 2 nights.');
  });

  it('says how Danny quotes prices and hands over in the words of his instructions', () => {
    const rules = RulesSchema.parse({ price_quoting: { style: 'base_plus_taxes' }, escalation: { group_booking: { rooms_over: 5, action: 'transfer' } } });
    expect(explainConfig(rules, 'price_quoting', ctx)).toBe('Danny quotes the base rate and says taxes and fees apply, and gives the total if the guest asks.');
    // The fallback when a transfer can't happen is the transfer setting's to say, once.
    expect(explainConfig(rules, 'escalation', ctx)).toBe('- Groups of more than 5 rooms: Danny offers to put the caller through to the team.');
  });

  it('every config type explains its default or an example value without throwing', () => {
    const rules = RulesSchema.parse({});
    for (const t of CONFIG_TYPES) {
      const v = (rules as Record<string, unknown>)[t.key];
      if (v !== undefined) expect(typeof t.explain(v as never, ctx)).toBe('string');
    }
  });
});

describe('same-day bookings', () => {
  const today = '2027-03-10';
  it('blocks tonight after the cut-off, with the configured action', () => {
    const rules = RulesSchema.parse({ same_day_booking: { allowed: true, cutoff_time: '20:00', after_cutoff: 'refuse' } });
    expect(R.checkStay(rules, today, '2027-03-11', today, '19:59')).toBeNull();
    expect(R.checkStay(rules, today, '2027-03-11', today, '20:00')).toMatchObject({ code: 'same_day', action: 'refuse' });
    expect(R.checkStay(rules, '2027-03-11', '2027-03-12', today, '23:00')).toBeNull();
  });
  it('blocks tonight entirely when not allowed', () => {
    const rules = RulesSchema.parse({ same_day_booking: { allowed: false } });
    expect(R.checkStay(rules, today, '2027-03-11', today, '08:00')?.code).toBe('same_day');
  });
  it('reads the hotel clock in its time zone', () => {
    expect(R.timeIn('America/Denver', new Date('2027-03-10T03:30:00Z'))).toBe('20:30');
  });
});

describe('length-of-stay discounts', () => {
  const rules = RulesSchema.parse({ length_of_stay_discount: { rules: [{ min_nights: 4, max_nights: 6, percent: 10, unit_groups: [2] }, { min_nights: 7, percent: 15 }] } });
  it('uses the first matching rule', () => {
    expect(R.stayDiscount(rules, '2', 5)).toBe(10);
    expect(R.stayDiscount(rules, '1', 5)).toBeNull();
    expect(R.stayDiscount(rules, '1', 7)).toBe(15);
    expect(R.stayDiscount(RulesSchema.parse({}), '1', 30)).toBeNull();
  });
});

describe('review fixes: config schemas', () => {
  it('a cancellation override without a fee keeps the base fee', () => {
    const rules = RulesSchema.parse({ cancellation: { base: { deadline_days: 7, fee: 35 }, overrides: [{ unit_groups: [1], deadline_days: 30 }] } });
    expect(R.cancellationFor(rules, '1')).toMatchObject({ deadline_days: 30, fee: 35 });
    expect(explainConfig(rules, 'cancellation', ctx)).toContain('Suite: free to cancel up to 30 days before arrival (less a $35 fee)');
  });
  it('refuses mistyped nested keys and deposits missing their value', () => {
    expect(RulesSchema.safeParse({ pets: { base: { allowed: true, max_pets: 2 } } }).success).toBe(false);
    expect(RulesSchema.safeParse({ deposit: { tiers: [{ type: 'percentage' }] } }).success).toBe(false);
    expect(RulesSchema.safeParse({ deposit: { tiers: [{ type: 'percentage', value: 150 }] } }).success).toBe(false);
    expect(RulesSchema.safeParse({ deposit: { tiers: [{ type: 'percentage', value: 50 }] } }).success).toBe(true);
  });
});
