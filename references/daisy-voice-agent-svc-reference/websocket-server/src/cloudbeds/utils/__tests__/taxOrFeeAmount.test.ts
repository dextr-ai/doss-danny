/* global describe, expect, it */
import { taxOrFeeAmountOn } from '@/cloudbeds/utils/taxOrFeeAmount';

// The Marlo's Service Fee: $10 a night until Feb 3 2026, $15 from Feb 4.
const SERVICE_FEE = {
  amount: '10',
  dateRanges: [
    { range: '2025-01-01/2026-02-03', amount: 10 },
    { range: '2026-02-04', amount: 15 },
  ],
};

describe('taxOrFeeAmountOn', () => {
  it('uses the amount of the range covering the night, both ends included', () => {
    expect(taxOrFeeAmountOn(SERVICE_FEE, '2025-01-01')).toBe(10);
    expect(taxOrFeeAmountOn(SERVICE_FEE, '2026-02-03')).toBe(10);
    expect(taxOrFeeAmountOn(SERVICE_FEE, '2026-02-04')).toBe(15);
  });

  it('an open-ended range covers every later night', () => {
    expect(taxOrFeeAmountOn(SERVICE_FEE, '2027-05-31')).toBe(15);
  });

  it('falls back to amount outside every range, or without ranges', () => {
    expect(taxOrFeeAmountOn(SERVICE_FEE, '2024-12-31')).toBe(10);
    expect(
      taxOrFeeAmountOn({ ...SERVICE_FEE, amount: '12' }, '2024-12-31'),
    ).toBe(12);
    expect(taxOrFeeAmountOn({ amount: '6.57' }, '2026-11-17')).toBe(6.57);
    expect(
      taxOrFeeAmountOn({ amount: '3', dateRanges: [] }, '2026-11-17'),
    ).toBe(3);
  });

  it('reads string amounts and skips a range with no usable amount', () => {
    expect(
      taxOrFeeAmountOn(
        {
          amount: '10',
          dateRanges: [
            { range: '2026-01-01/2026-12-31', amount: 'n/a' },
            { range: '2026-06-01', amount: '17.5' },
          ],
        },
        '2026-07-04',
      ),
    ).toBe(17.5);
  });
});
