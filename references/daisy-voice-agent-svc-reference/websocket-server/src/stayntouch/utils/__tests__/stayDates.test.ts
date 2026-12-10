import { GetReservationStayDateResponse } from '../../types/GetReservationResponse';
import { computeStayDatesTotals } from '../stayDates';

function night(
  overrides: Partial<GetReservationStayDateResponse> = {},
): GetReservationStayDateResponse {
  return {
    date: '2026-12-23',
    id: 1,
    amount: '84.00',
    net_amount: '76.36',
    tax_amount: '7.64',
    exclusive_tax_amount: '0.00',
    inclusive_tax_amount: '7.64',
    rate_id: 1,
    rate_suppressed: false,
    room_type_id: 1,
    adults: 2,
    children: 0,
    infants: 0,
    ...overrides,
  };
}

describe('computeStayDatesTotals', () => {
  it('sums amount per night when taxes are inclusive', () => {
    const nights = Array.from({ length: 6 }, (_, i) =>
      night({ id: i, date: `2026-12-${23 + i}` }),
    );

    expect(computeStayDatesTotals(nights)).toEqual({
      totalAmount: 504,
      exclusiveTax: 0,
    });
  });

  it('adds exclusive tax on top of amount', () => {
    const result = computeStayDatesTotals([
      night({ amount: '100.00', exclusive_tax_amount: '10.50' }),
      night({ amount: '100.00', exclusive_tax_amount: '10.50' }),
    ]);

    expect(result).toEqual({ totalAmount: 221, exclusiveTax: 21 });
  });

  it('treats unparseable amounts as zero', () => {
    expect(
      computeStayDatesTotals([night({ amount: 'n/a' as unknown as string })]),
    ).toEqual({ totalAmount: 0, exclusiveTax: 0 });
  });
});
