import { describe, expect, it } from 'vitest';
import { RulesSchema } from '../src/hotelkit/schema.js';
import * as R from '../src/hotelkit/rules.js';

const rules = RulesSchema.parse({
  pets: {
    base: { allowed: true, max_per_room: 2, fee: { amount: 15, per: 'pet_per_night' } },
    overrides: [
      { unit_groups: [18150, 18151], fee: { amount: 5, per: 'pet_per_night' } },
      { unit_groups: [999], allowed: false },
    ],
  },
  deposit: {
    tiers: [
      { min_nights: 1, max_nights: 2, type: 'first_night_plus_tax' },
      { min_nights: 3, type: 'percentage', value: 50 },
    ],
  },
  min_stay: { default_nights: 1, ranges: [{ from: '2027-12-24', to: '2027-12-31', nights: 2 }] },
  closures: [{ from: '2027-02-01', to: '2027-02-28', reason: 'snow' }],
  booking_window: { max_days_ahead: 180 },
  escalation: { group_booking: { rooms_over: 5, action: 'take_message' } },
  blocklist: ['+1 (555) 010-9999'],
});

describe('per-room pet rules (Los Rios example)', () => {
  it('uses the base fee for most rooms', () => {
    const p = R.petPolicyFor(rules, '1');
    expect(R.petFee(p, 2, 3)).toBe(90); // $15 x 2 pets x 3 nights
  });
  it('uses the discounted fee for listed unit groups and keeps the base max', () => {
    const p = R.petPolicyFor(rules, '18150');
    expect(R.petFee(p, 2, 3)).toBe(30);
    expect(R.petProblem(p, 3)).toMatch(/maximum 2/);
  });
  it('blocks pets where the override disallows them', () => {
    expect(R.petProblem(R.petPolicyFor(rules, '999'), 1)).toMatch(/not allowed/);
  });
  it('allows no pets when the hotel has no pet config', () => {
    expect(R.petPolicyFor(RulesSchema.parse({}), '1').allowed).toBe(false);
  });
});

describe('deposit tiers (Pension Anna example)', () => {
  it('1-2 nights: first night plus tax', () => {
    expect(R.depositFor(rules, '1', { total: 220, taxes: 20, nightly: [100, 100] })).toEqual({ amount: 110, rule: 'first night plus tax' });
  });
  it('3+ nights: 50%', () => {
    expect(R.depositFor(rules, '1', { total: 330, taxes: 30, nightly: [100, 100, 100] })?.amount).toBe(165);
  });
});

describe('stay checks', () => {
  const today = '2027-01-10';
  it('rejects past and inverted dates', () => {
    expect(R.checkStay(rules, '2027-01-01', '2027-01-03', today)?.code).toBe('past_date');
    expect(R.checkStay(rules, '2027-01-12', '2027-01-12', today)?.code).toBe('bad_dates');
  });
  it('catches closures overlapping any night, not the check-out day', () => {
    expect(R.checkStay(rules, '2027-01-30', '2027-02-02', today)?.code).toBe('closed');
    expect(R.checkStay(rules, '2027-01-30', '2027-02-01', today)).toBeNull();
  });
  it('applies date-range minimum stays', () => {
    expect(R.checkStay(rules, '2027-12-25', '2027-12-26', '2027-07-01')?.code).toBe('min_stay');
    expect(R.checkStay(rules, '2027-12-25', '2027-12-27', '2027-07-01')).toBeNull();
  });
  it('flags bookings beyond the window', () => {
    expect(R.checkStay(rules, '2027-09-01', '2027-09-02', today)?.code).toBe('beyond_window');
  });
  it('escalates groups over the limit', () => {
    expect(R.groupEscalation(rules, 5)).toBeNull();
    expect(R.groupEscalation(rules, 6)?.action).toBe('take_message');
  });
  it('matches blocked numbers regardless of formatting', () => {
    expect(R.isBlocked(rules, '+15550109999')).toBe(true);
    expect(R.isBlocked(rules, '+15550100000')).toBe(false);
  });
});
