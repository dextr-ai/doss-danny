/* global describe, expect, it */
import {
  LITE_NIGHTLY_RATES_MAX_NIGHTS,
  liteFridayNight,
  liteNightlyRates,
  liteRatePlanOptionsText,
  liteRatePlanText,
  liteStayDate,
} from '@/cloudbeds/utils/liteAvailabilityText';

/** Consecutive nights from 2099-10-16 (a Friday), each at `rate`. */
function nights(count: number, rate = 100) {
  return Array.from({ length: count }, (_, index) => ({
    date: `2099-10-${String(16 + index).padStart(2, '0')}`,
    rate_amount: rate,
  }));
}

describe('liteStayDate', () => {
  it.each([
    ['2099-10-15', 'Thursday, 2099-10-15'],
    ['2099-10-16', 'Friday, 2099-10-16'],
    ['2099-10-18', 'Sunday, 2099-10-18'],
  ])('%s -> %s', (date, expected) => {
    expect(liteStayDate(date)).toBe(expected);
  });
});

describe('liteNightlyRates', () => {
  it('names each night with its weekday and base rate', () => {
    expect(
      liteNightlyRates('USD', [
        { date: '2099-10-16', rate_amount: 143 },
        { date: '2099-10-17', rate_amount: 152 },
      ]),
    ).toBe(
      ' Base rate per night: Friday 2099-10-16 $143.00, Saturday 2099-10-17 $152.00.',
    );
  });

  it('says nothing for a single night, whose rate is the total already', () => {
    expect(liteNightlyRates('USD', nights(1))).toBe('');
  });

  it(`lists up to ${LITE_NIGHTLY_RATES_MAX_NIGHTS} nights and nothing for longer stays`, () => {
    expect(
      liteNightlyRates('USD', nights(LITE_NIGHTLY_RATES_MAX_NIGHTS)),
    ).toContain('Base rate per night: Friday 2099-10-16 $100.00,');
    expect(
      liteNightlyRates('USD', nights(LITE_NIGHTLY_RATES_MAX_NIGHTS + 1)),
    ).toBe('');
  });
});

describe('liteFridayNight', () => {
  it.each([
    ['Tuesday', '2099-10-13', 'Friday', '2099-10-16', 'no'],
    ['Wednesday', '2099-10-14', 'Friday', '2099-10-16', 'no'],
    ['Thursday', '2099-10-15', 'Friday', '2099-10-16', 'no'],
    ['Thursday', '2099-10-15', 'Saturday', '2099-10-17', 'yes'],
    ['Friday', '2099-10-16', 'Saturday', '2099-10-17', 'yes'],
    ['Saturday', '2099-10-17', 'Monday', '2099-10-19', 'no'],
    ['Saturday', '2099-10-17', 'Saturday', '2099-10-24', 'yes'],
    ['Thanksgiving Tuesday', '2026-11-24', 'Friday', '2026-11-27', 'no'],
    ['Thursday', '2099-12-31', 'Saturday', '2100-01-02', 'yes'],
  ])(
    '%s %s to %s %s -> %s',
    (_checkInDay, checkIn, _checkOutDay, checkOut, expected) => {
      expect(liteFridayNight(checkIn, checkOut)).toBe(
        ` Friday night in this stay: ${expected}.`,
      );
    },
  );

  it.each([
    '2099-10-10',
    '2099-10-11',
    '2099-10-12',
    '2099-10-13',
    '2099-10-14',
    '2099-10-15',
    '2099-10-16',
  ])('says yes for any stay of 7 or more nights from %s', (checkIn) => {
    const checkInDay = Number(checkIn.slice(-2));
    for (const nightsCount of [7, 8, 15]) {
      const checkOut = `2099-10-${String(checkInDay + nightsCount).padStart(2, '0')}`;
      expect(liteFridayNight(checkIn, checkOut)).toBe(
        ' Friday night in this stay: yes.',
      );
    }
  });
});

describe('liteRatePlanText', () => {
  it('names a discounted plan with the standard rate', () => {
    expect(
      liteRatePlanText('USD', {
        rate_code: 'Weekday Savings',
        standard_total: 318,
      }),
    ).toBe(
      " This is the hotel's 'Weekday Savings' rate (standard rate $318.00 before taxes and fees).",
    );
  });

  it('names the plan alone when the default plan is not offered', () => {
    expect(
      liteRatePlanText('USD', {
        rate_code: 'Weekday Savings',
        standard_total: null,
      }),
    ).toBe(" This is the hotel's 'Weekday Savings' rate.");
  });

  it('says nothing on the default plan or without a plan', () => {
    expect(
      liteRatePlanText('USD', { rate_code: null, standard_total: 318 }),
    ).toBe('');
    expect(liteRatePlanText('USD', undefined)).toBe('');
  });
});

describe('liteRatePlanText with a promo code', () => {
  it('names the code when its plan gave the price', () => {
    expect(
      liteRatePlanText('USD', {
        rate_code: 'Black & Gold',
        standard_total: 398,
        promo_code: 'APP10',
      }),
    ).toBe(
      " This is the hotel's 'Black & Gold' rate (code APP10, standard rate $398.00 before taxes and fees).",
    );
  });

  it('says the code is not lower when a public plan won', () => {
    expect(
      liteRatePlanText('USD', {
        rate_code: null,
        standard_total: 318,
        promo_code_not_applied: {
          promo_code: 'APP10',
          rate_code: 'Black & Gold',
        },
      }),
    ).toBe(
      " The 'Black & Gold' rate (code APP10) isn't lower for these dates.",
    );
  });

  it('says the code has no rate when Cloudbeds offers none for the room', () => {
    expect(
      liteRatePlanText('USD', {
        rate_code: 'Weekday Savings',
        standard_total: null,
        promo_code_not_applied: { promo_code: 'APP10', rate_code: null },
      }),
    ).toBe(
      " This is the hotel's 'Weekday Savings' rate. The code APP10 has no rate for this room on these dates.",
    );
  });
});

describe('liteRatePlanOptionsText', () => {
  const pricing = (
    total: number,
    due: number,
    stayDates: { date: string; rate_amount: number }[] = [],
  ) => ({
    base_rate: total - 20,
    taxes: 15,
    fees: 5,
    total_amount: total,
    amountCharged: due,
    stay_dates: stayDates,
  });

  it('lists each rate with its price and deposit, the full amount marked', () => {
    expect(
      liteRatePlanOptionsText(
        '$',
        [
          { rate_plan: { rate_code: 'Pay Now' }, pricing: pricing(200, 200) },
          { rate_plan: { rate_code: 'Book Direct' }, pricing: pricing(250, 0) },
        ],
        300,
        false,
      ),
    ).toBe(
      " on these rates (standard rate $300.00 before taxes and fees): 'Pay Now': base rate $180.00, taxes of $15.00, fees of $5.00, total of $200.00, initial deposit $200.00 (the full amount). 'Book Direct': base rate $230.00, taxes of $15.00, fees of $5.00, total of $250.00, initial deposit $0.00. Send the chosen rate's name as rate_code to book it.",
    );
  });

  it('names the default plan and a promo code, and says when no payment is needed', () => {
    expect(
      liteRatePlanOptionsText(
        '$',
        [
          {
            rate_plan: { rate_code: 'App Deal', promo_code: 'APP10' },
            pricing: pricing(100, 0),
          },
          { rate_plan: { rate_code: null }, pricing: pricing(120, 0) },
        ],
        null,
        true,
      ),
    ).toBe(
      " on these rates: 'App Deal' (code APP10): base rate $80.00, taxes of $15.00, fees of $5.00, total of $100.00, no payment required. 'default': base rate $100.00, taxes of $15.00, fees of $5.00, total of $120.00, no payment required. Send the chosen rate's name as rate_code to book it.",
    );
  });

  it("spells out each rate's own nights before taxes and fees, adding up to its base rate", () => {
    expect(
      liteRatePlanOptionsText(
        '$',
        [
          {
            rate_plan: { rate_code: 'Pay Now' },
            pricing: pricing(200, 200, [
              { date: '2099-10-16', rate_amount: 85.5 },
              { date: '2099-10-17', rate_amount: 94.5 },
            ]),
          },
          {
            rate_plan: { rate_code: 'Book Direct' },
            pricing: pricing(250, 0, [
              { date: '2099-10-16', rate_amount: 110 },
              { date: '2099-10-17', rate_amount: 120 },
            ]),
          },
        ],
        300,
        false,
      ),
    ).toBe(
      " on these rates (standard rate $300.00 before taxes and fees): 'Pay Now': base rate $180.00 (per night before taxes and fees: Friday 2099-10-16 $85.50, Saturday 2099-10-17 $94.50), taxes of $15.00, fees of $5.00, total of $200.00, initial deposit $200.00 (the full amount). 'Book Direct': base rate $230.00 (per night before taxes and fees: Friday 2099-10-16 $110.00, Saturday 2099-10-17 $120.00), taxes of $15.00, fees of $5.00, total of $250.00, initial deposit $0.00. Send the chosen rate's name as rate_code to book it.",
    );
  });

  it('lists sub-cent nights so they add up to the base rate shown', () => {
    const text = liteRatePlanOptionsText(
      '$',
      [
        {
          rate_plan: { rate_code: 'Cyber' },
          pricing: {
            base_rate: 200.008,
            taxes: 15,
            fees: 5,
            total_amount: 220.008,
            amountCharged: 0,
            stay_dates: [
              { date: '2099-10-16', rate_amount: 100.004 },
              { date: '2099-10-17', rate_amount: 100.004 },
            ],
          },
        },
      ],
      null,
      false,
    );
    expect(text).toContain(
      "'Cyber': base rate $200.01 (per night before taxes and fees: Friday 2099-10-16 $100.00, Saturday 2099-10-17 $100.01), taxes",
    );
  });

  it(`lists no nights for one night or more than ${LITE_NIGHTLY_RATES_MAX_NIGHTS}`, () => {
    const text = liteRatePlanOptionsText(
      '$',
      [
        {
          rate_plan: { rate_code: 'One Night' },
          pricing: pricing(120, 0, nights(1)),
        },
        {
          rate_plan: { rate_code: 'Long Stay' },
          pricing: pricing(1520, 0, nights(LITE_NIGHTLY_RATES_MAX_NIGHTS + 1)),
        },
      ],
      null,
      false,
    );
    expect(text).toContain("'One Night': base rate $100.00, taxes");
    expect(text).toContain("'Long Stay': base rate $1500.00, taxes");
    expect(text).not.toContain('per night');
  });
});
