/* global describe, expect, it */
import { GetQuoteResponse } from '@/resNexus/model/response/quote';
import { DiscountType } from '@/types/discount';
import { LengthOfStayDiscountPolicy } from '@/types/hotelConfiguration';
import dayjs from 'dayjs';
import { applyLengthOfStayDiscountPolicyToQuote } from '../helper';

const SUNDAY_TO_THURSDAY = [0, 1, 2, 3, 4];

const policy: LengthOfStayDiscountPolicy = {
  enabled: true,
  rules: [
    {
      min_nights: 3,
      max_nights: 3,
      discount_type: DiscountType.PERCENTAGE,
      discount_value: 15,
    },
    {
      min_nights: 4,
      max_nights: 4,
      discount_type: DiscountType.PERCENTAGE,
      discount_value: 20,
    },
    {
      min_nights: 5,
      max_nights: 6,
      discount_type: DiscountType.PERCENTAGE,
      discount_value: 25,
    },
    {
      min_nights: 2,
      max_nights: 6,
      stay_days_of_week: SUNDAY_TO_THURSDAY,
      discount_type: DiscountType.PERCENTAGE,
      discount_value: 15,
    },
  ],
};

// 2027-03-07 is a Sunday. $100 a night, 10% tax.
function quoteFor(checkIn: string, checkOut: string): GetQuoteResponse {
  const nights = dayjs(checkOut).diff(dayjs(checkIn), 'day');
  const rateForDateList = Array.from({ length: nights }, (_, i) => ({
    ResDate: dayjs(checkIn).add(i, 'day').format('YYYY-MM-DD'),
    Rate: 100,
  }));
  return {
    check_in: checkIn,
    check_out: checkOut,
    unit_group_id: 1,
    base_rate: 100 * nights,
    taxes: 10 * nights,
    fees: 0,
    total_amount: 110 * nights,
    amountCharged: 110 * nights,
    rate_for_date_list: rateForDateList,
  };
}

describe('applyLengthOfStayDiscountPolicyToQuote with stay_days_of_week', () => {
  it('applies the midweek rule to 2 nights that are both Sunday–Thursday', () => {
    const quote = applyLengthOfStayDiscountPolicyToQuote(
      quoteFor('2027-03-07', '2027-03-09'),
      policy,
    );

    expect(quote.base_rate).toBe(170);
    expect(quote.taxes).toBe(17);
    expect(quote.platform_pricing?.length_of_stay_discount_incl_tax).toBe(33);
  });

  it('gives no discount to 2 nights that include a Friday', () => {
    const quote = applyLengthOfStayDiscountPolicyToQuote(
      quoteFor('2027-03-11', '2027-03-13'),
      policy,
    );

    expect(quote.base_rate).toBe(200);
    expect(quote.platform_pricing?.length_of_stay_discount_incl_tax).toBe(0);
  });

  it('gives no discount to a single midweek night', () => {
    const quote = applyLengthOfStayDiscountPolicyToQuote(
      quoteFor('2027-03-08', '2027-03-09'),
      policy,
    );

    expect(quote.base_rate).toBe(100);
  });

  it('lets an earlier night-count rule win over the midweek rule', () => {
    const quote = applyLengthOfStayDiscountPolicyToQuote(
      quoteFor('2027-03-07', '2027-03-11'),
      policy,
    );

    expect(quote.base_rate).toBe(320);
  });

  it('applies the 3-night rule to a weekend stay', () => {
    const quote = applyLengthOfStayDiscountPolicyToQuote(
      quoteFor('2027-03-11', '2027-03-14'),
      policy,
    );

    expect(quote.base_rate).toBe(255);
  });

  it('gives no discount to a 7-night stay', () => {
    const quote = applyLengthOfStayDiscountPolicyToQuote(
      quoteFor('2027-03-07', '2027-03-14'),
      policy,
    );

    expect(quote.base_rate).toBe(700);
  });
});

describe('applyLengthOfStayDiscountPolicyToQuote with excluded_night_ranges', () => {
  // Memorial Day 2027 is Monday 2027-05-31: nights Fri 05-28 to Sun 05-30.
  const MEMORIAL_DAY_WEEKEND = {
    start_date: '2027-05-28',
    end_date: '2027-05-30',
  };
  const withHolidays: LengthOfStayDiscountPolicy = {
    ...policy,
    rules: policy.rules.map((rule) => ({
      ...rule,
      excluded_night_ranges: [MEMORIAL_DAY_WEEKEND],
    })),
  };

  it('gives no discount to a 3-night stay inside the excluded range', () => {
    const quote = applyLengthOfStayDiscountPolicyToQuote(
      quoteFor('2027-05-28', '2027-05-31'),
      withHolidays,
    );

    expect(quote.base_rate).toBe(300);
    expect(quote.platform_pricing?.length_of_stay_discount_incl_tax).toBe(0);
  });

  it('discounts only the nights outside the range, by how many there are', () => {
    // Wed 26 + Thu 27 are 2 midweek nights (15%); Fri 28 is full price.
    const quote = applyLengthOfStayDiscountPolicyToQuote(
      quoteFor('2027-05-26', '2027-05-29'),
      withHolidays,
    );

    expect(quote.base_rate).toBe(270);
    expect(quote.taxes).toBe(27);
    expect(quote.platform_pricing?.length_of_stay_discount_incl_tax).toBe(33);
    expect(quote.rate_for_date_list?.map((rate) => rate.Rate)).toEqual([
      85, 85, 100,
    ]);
  });

  it('gives Thursday and Monday around a holiday weekend the midweek rate', () => {
    // Thu 27 May to Tue 1 Jun: Fri-Sun full price, Thu + Mon = 2 weeknights.
    const quote = applyLengthOfStayDiscountPolicyToQuote(
      quoteFor('2027-05-27', '2027-06-01'),
      withHolidays,
    );

    expect(quote.base_rate).toBe(470);
    expect(quote.taxes).toBe(47);
    expect(quote.total_amount).toBe(517);
    expect(quote.rate_for_date_list?.map((rate) => rate.Rate)).toEqual([
      85, 100, 100, 100, 85,
    ]);
  });

  it('rounds each discounted night the same way as the whole-stay path', () => {
    // Wed 26 + Thu 27 at $0.10: 15% off rounds each night to $0.09, so the
    // stay drops by $0.02 in total.
    const quote = quoteFor('2027-05-26', '2027-05-29');
    quote.rate_for_date_list = quote.rate_for_date_list!.map((rate) => ({
      ...rate,
      Rate: 0.1,
    }));
    quote.base_rate = 0.3;
    quote.taxes = 0;
    quote.total_amount = 0.3;
    quote.amountCharged = 0.3;

    const result = applyLengthOfStayDiscountPolicyToQuote(quote, withHolidays);

    expect(result.rate_for_date_list?.map((rate) => rate.Rate)).toEqual([
      0.09, 0.09, 0.1,
    ]);
    expect(result.base_rate).toBe(0.28);
  });

  it('uses the night-count tier for the nights outside the range', () => {
    // Wed 26 to Tue 1 Jun: Wed, Thu, Mon = 3 nights (15%).
    const quote = applyLengthOfStayDiscountPolicyToQuote(
      quoteFor('2027-05-26', '2027-06-01'),
      withHolidays,
    );

    expect(quote.base_rate).toBe(555);
  });

  it('gives no discount when only one night is outside the range', () => {
    const quote = applyLengthOfStayDiscountPolicyToQuote(
      quoteFor('2027-05-27', '2027-05-31'),
      withHolidays,
    );

    expect(quote.base_rate).toBe(400);
    expect(quote.platform_pricing?.length_of_stay_discount_incl_tax).toBe(0);
  });

  it('respects max_stay_nights on the whole stay', () => {
    // Mon 24 May to Tue 1 Jun is 8 nights; 5 fall outside the range.
    const capped: LengthOfStayDiscountPolicy = {
      ...withHolidays,
      rules: withHolidays.rules.map((rule) => ({
        ...rule,
        max_stay_nights: 6,
      })),
    };

    const quote = applyLengthOfStayDiscountPolicyToQuote(
      quoteFor('2027-05-24', '2027-06-01'),
      capped,
    );

    expect(quote.base_rate).toBe(800);
    expect(quote.platform_pricing?.length_of_stay_discount_incl_tax).toBe(0);
  });

  it('gives no discount when nightly rates are missing for part of the stay', () => {
    const quote = quoteFor('2027-05-27', '2027-06-01');
    quote.rate_for_date_list = quote.rate_for_date_list!.slice(0, 2);

    const result = applyLengthOfStayDiscountPolicyToQuote(quote, withHolidays);

    expect(result.base_rate).toBe(500);
    expect(result.platform_pricing?.length_of_stay_discount_incl_tax).toBe(0);
  });

  it('skips a flat rule when the stay has an excluded night', () => {
    const flat: LengthOfStayDiscountPolicy = {
      enabled: true,
      rules: [
        {
          min_nights: 2,
          max_nights: null,
          discount_type: DiscountType.FLAT,
          discount_value: 50,
          excluded_night_ranges: [MEMORIAL_DAY_WEEKEND],
        },
      ],
    };

    const quote = applyLengthOfStayDiscountPolicyToQuote(
      quoteFor('2027-05-26', '2027-05-29'),
      flat,
    );

    expect(quote.base_rate).toBe(300);
  });

  it('treats the check-out date as not a night', () => {
    const quote = applyLengthOfStayDiscountPolicyToQuote(
      quoteFor('2027-05-25', '2027-05-28'),
      withHolidays,
    );

    expect(quote.base_rate).toBe(255);
  });

  it('applies the discount right after the excluded range ends', () => {
    const quote = applyLengthOfStayDiscountPolicyToQuote(
      quoteFor('2027-05-31', '2027-06-03'),
      withHolidays,
    );

    expect(quote.base_rate).toBe(255);
  });

  it('only skips the rule that has the range', () => {
    const midweekOnlyExcluded: LengthOfStayDiscountPolicy = {
      ...policy,
      rules: policy.rules.map((rule) =>
        rule.stay_days_of_week
          ? {
              ...rule,
              excluded_night_ranges: [
                { start_date: '2027-03-07', end_date: '2027-03-08' },
              ],
            }
          : rule,
      ),
    };

    const midweek = applyLengthOfStayDiscountPolicyToQuote(
      quoteFor('2027-03-07', '2027-03-09'),
      midweekOnlyExcluded,
    );
    const threeNights = applyLengthOfStayDiscountPolicyToQuote(
      quoteFor('2027-03-07', '2027-03-10'),
      midweekOnlyExcluded,
    );

    expect(midweek.base_rate).toBe(200);
    expect(threeNights.base_rate).toBe(255);
  });
});
