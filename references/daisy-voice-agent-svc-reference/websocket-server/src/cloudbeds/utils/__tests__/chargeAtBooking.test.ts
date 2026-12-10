import { chargeDiffersFromDueNow } from '../chargeAtBooking';

describe('chargeDiffersFromDueNow', () => {
  it('treats an exact five-cent difference as rounding', () => {
    // 300.29 - 300.24 is 0.05000000000001137 in floating point.
    expect(
      chargeDiffersFromDueNow({ amountCharged: 300.29, amountDueNow: 300.24 }),
    ).toBe(false);
    expect(
      chargeDiffersFromDueNow({ amountCharged: 300.24, amountDueNow: 300.29 }),
    ).toBe(false);
  });

  it('flags a difference of more than five cents', () => {
    expect(
      chargeDiffersFromDueNow({ amountCharged: 300.24, amountDueNow: 300.3 }),
    ).toBe(true);
    expect(
      chargeDiffersFromDueNow({ amountCharged: 303, amountDueNow: 342.39 }),
    ).toBe(true);
  });

  it('does not flag a matching charge', () => {
    expect(
      chargeDiffersFromDueNow({ amountCharged: 100, amountDueNow: 100 }),
    ).toBe(false);
  });
});
