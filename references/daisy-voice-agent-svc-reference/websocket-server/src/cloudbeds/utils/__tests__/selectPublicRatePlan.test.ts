/* global describe, expect, it */
import { CloudbedsRoomTypeRatePlan } from '@/cloudbeds/types';
import {
  allowedPromoCode,
  findOfferedRatePlan,
  mergePromoRows,
  publicRatePlanSettings,
  selectPublicRatePlan,
  toCloudbedsRate,
} from '@/cloudbeds/utils/selectPublicRatePlan';

// 2099-10-15 (Thursday) to 2099-10-17: two nights.
const STAY = { startDate: '2099-10-15', endDate: '2099-10-17' };
const NO_EXCLUSIONS = { excludeRatePlans: [] };

function row(
  ratePlanNamePublic: string,
  roomRateID: string,
  nightlyRates: Array<number | null>,
  overrides: Partial<CloudbedsRoomTypeRatePlan> = {},
): CloudbedsRoomTypeRatePlan {
  return {
    propertyID: '320454',
    roomTypeID: '674377',
    roomTypeName: 'Deluxe Queen',
    roomsAvailable: 3,
    roomRateID,
    ratePlanNamePublic,
    roomRateDetailed: nightlyRates.map((rate, index) => ({
      date: `2099-10-${15 + index}`,
      rate: rate as number,
    })),
    ...overrides,
  };
}

describe('publicRatePlanSettings', () => {
  it('is off unless public_rate_plans is exactly true', () => {
    expect(publicRatePlanSettings(null)).toBeNull();
    expect(publicRatePlanSettings(undefined)).toBeNull();
    expect(publicRatePlanSettings({ allowed: ['BAR'] })).toBeNull();
    expect(publicRatePlanSettings({ public_rate_plans: false })).toBeNull();
  });

  it('returns the excluded plan names when on', () => {
    expect(publicRatePlanSettings({ public_rate_plans: true })).toEqual({
      excludeRatePlans: [],
      promoCodes: [],
    });
    expect(
      publicRatePlanSettings({
        public_rate_plans: true,
        exclude_rate_plans: ['Breakfast'],
      }),
    ).toEqual({ excludeRatePlans: ['Breakfast'], promoCodes: [] });
  });
});

describe('selectPublicRatePlan', () => {
  it('picks the lowest total, ahead of the default and a pricier public plan', () => {
    const selection = selectPublicRatePlan(
      [
        row('default', '100', [159, 169]),
        row('Breakfast', '300', [189, 199]),
        row('Weekday Savings', '200', [135.15, 143.65]),
      ],
      STAY,
      NO_EXCLUSIONS,
    );

    expect(selection?.row.ratePlanNamePublic).toBe('Weekday Savings');
    expect(selection?.total).toBe(278.8);
    expect(selection?.isDefault).toBe(false);
    expect(selection?.standardTotal).toBe(328);
    expect(selection?.nights).toEqual([
      { date: '2099-10-15', rate: 135.15 },
      { date: '2099-10-16', rate: 143.65 },
    ]);
  });

  it('prefers the default plan on a tie', () => {
    const selection = selectPublicRatePlan(
      [row('Same Price', '50', [100, 100]), row('default', '100', [100, 100])],
      STAY,
      NO_EXCLUSIONS,
    );

    expect(selection?.row.roomRateID).toBe('100');
    expect(selection?.isDefault).toBe(true);
  });

  it('breaks a tie between other plans by the lowest roomRateID', () => {
    const selection = selectPublicRatePlan(
      [
        row('default', '1', [120, 120]),
        row('Plan B', '900', [90, 90]),
        row('Plan A', '85', [90, 90]),
      ],
      STAY,
      NO_EXCLUSIONS,
    );

    expect(selection?.row.roomRateID).toBe('85');
  });

  it('rejects a plan that is missing a night of the stay', () => {
    const selection = selectPublicRatePlan(
      [row('default', '100', [159, 169]), row('Stay 2 Save', '200', [99])],
      STAY,
      NO_EXCLUSIONS,
    );

    expect(selection?.row.ratePlanNamePublic).toBe('default');
  });

  it('rejects a plan with a night listed twice', () => {
    const doubled = row('Cheap', '200', [80, 80]);
    doubled.roomRateDetailed.push({ date: '2099-10-15', rate: 10 });

    const selection = selectPublicRatePlan(
      [row('default', '100', [159, 169]), doubled],
      STAY,
      NO_EXCLUSIONS,
    );

    expect(selection?.row.ratePlanNamePublic).toBe('default');
  });

  it.each([
    ['zero', 0],
    ['missing', null],
    ['negative', -5],
  ])('rejects a plan with a %s nightly rate', (_label, badRate) => {
    const selection = selectPublicRatePlan(
      [row('default', '100', [159, 169]), row('Cheap', '200', [80, badRate])],
      STAY,
      NO_EXCLUSIONS,
    );

    expect(selection?.row.ratePlanNamePublic).toBe('default');
  });

  it('ignores nights listed outside the stay', () => {
    const selection = selectPublicRatePlan(
      [row('default', '100', [100, 100, 500])],
      STAY,
      NO_EXCLUSIONS,
    );

    expect(selection?.total).toBe(200);
  });

  it('never picks an excluded plan, whatever its case', () => {
    const selection = selectPublicRatePlan(
      [
        row('default', '100', [159, 169]),
        row('Non-Refundable', '200', [99, 99]),
      ],
      STAY,
      { excludeRatePlans: [' non-refundable '] },
    );

    expect(selection?.row.ratePlanNamePublic).toBe('default');
  });

  it('still reports the standard total when the default plan is excluded', () => {
    const selection = selectPublicRatePlan(
      [row('default', '100', [159, 169]), row('Weekday', '200', [140, 140])],
      STAY,
      { excludeRatePlans: ['default'] },
    );

    expect(selection?.row.ratePlanNamePublic).toBe('Weekday');
    expect(selection?.standardTotal).toBe(328);
  });

  it('skips a plan with no rooms left', () => {
    const selection = selectPublicRatePlan(
      [
        row('default', '100', [159, 169]),
        row('Weekday Savings', '200', [135, 143], { roomsAvailable: 0 }),
      ],
      STAY,
      NO_EXCLUSIONS,
    );

    expect(selection?.row.ratePlanNamePublic).toBe('default');
  });

  it('returns null when no plan can be booked', () => {
    expect(
      selectPublicRatePlan(
        [
          row('default', '100', [159, 169], { roomsAvailable: 0 }),
          row('Stay 2 Save', '200', [99]),
        ],
        STAY,
        NO_EXCLUSIONS,
      ),
    ).toBeNull();
    expect(selectPublicRatePlan([], STAY, NO_EXCLUSIONS)).toBeNull();
  });

  it('has no standard total when the default plan is not offered', () => {
    const selection = selectPublicRatePlan(
      [row('Weekday Savings', '200', [135, 143])],
      STAY,
      NO_EXCLUSIONS,
    );

    expect(selection?.standardTotal).toBeNull();
  });

  it('honours a preferred plan name that is still bookable, even when pricier', () => {
    const selection = selectPublicRatePlan(
      [
        row('default', '100', [159, 169]),
        row('Breakfast', '300', [189, 199]),
        row('Weekday Savings', '200', [135, 143]),
      ],
      STAY,
      { ...NO_EXCLUSIONS, preferredRatePlanName: 'breakfast' },
    );

    expect(selection?.row.ratePlanNamePublic).toBe('Breakfast');
  });

  it('falls back to the cheapest plan when the preferred one is not bookable or excluded', () => {
    const rows = [
      row('default', '100', [159, 169]),
      row('Weekday Savings', '200', [135, 143]),
      row('Stay 2 Save', '400', [99]),
      row('Breakfast', '300', [189, 199]),
    ];

    expect(
      selectPublicRatePlan(rows, STAY, {
        ...NO_EXCLUSIONS,
        preferredRatePlanName: 'Stay 2 Save',
      })?.row.ratePlanNamePublic,
    ).toBe('Weekday Savings');
    expect(
      selectPublicRatePlan(rows, STAY, {
        excludeRatePlans: ['Breakfast'],
        preferredRatePlanName: 'Breakfast',
      })?.row.ratePlanNamePublic,
    ).toBe('Weekday Savings');
    expect(
      selectPublicRatePlan(rows, STAY, {
        ...NO_EXCLUSIONS,
        preferredRatePlanName: '5STAR',
      })?.row.ratePlanNamePublic,
    ).toBe('Weekday Savings');
  });
});

describe('findOfferedRatePlan', () => {
  const rows = [
    row('default', '100', [159, 169]),
    row('Weekday Savings', '200', [135, 143]),
  ];

  it('finds the quoted plan while it still covers the stay', () => {
    expect(findOfferedRatePlan(rows, STAY, '200', NO_EXCLUSIONS)?.total).toBe(
      278,
    );
  });

  it('does not find a plan Cloudbeds no longer lists or that no longer covers the stay', () => {
    expect(findOfferedRatePlan(rows, STAY, '999', NO_EXCLUSIONS)).toBeNull();
    expect(
      findOfferedRatePlan(
        [row('Weekday Savings', '200', [135])],
        STAY,
        '200',
        NO_EXCLUSIONS,
      ),
    ).toBeNull();
  });

  it('does not find a plan the hotel has since excluded', () => {
    expect(
      findOfferedRatePlan(rows, STAY, '200', {
        excludeRatePlans: ['Weekday Savings'],
      }),
    ).toBeNull();
  });
});

describe('toCloudbedsRate', () => {
  it('builds the getRate-shaped rate from the plan offer', () => {
    const offer = findOfferedRatePlan(
      [
        row('Weekday Savings', '200', [135, 143], {
          roomsAvailable: 4,
          derivedType: 'percentage',
        }),
      ],
      STAY,
      '200',
      NO_EXCLUSIONS,
    );

    expect(toCloudbedsRate(offer!)).toEqual({
      rateID: '200',
      isDerived: true,
      roomRate: 278,
      totalRate: 278,
      roomsAvailable: 4,
      daysOfWeek: null,
      roomRateDetailed: [
        { date: '2099-10-15', rate: 135, totalRate: 135, roomsAvailable: 4 },
        { date: '2099-10-16', rate: 143, totalRate: 143, roomsAvailable: 4 },
      ],
    });
  });
});

describe('promo codes', () => {
  const promoRow = (
    roomRateID: string,
    nightlyRates: number[],
    name = 'Black & Gold',
  ) => row(name, roomRateID, nightlyRates, { promoCode: 'APP10' });

  it('reads the allowed codes, trimmed, without blanks', () => {
    expect(
      publicRatePlanSettings({
        public_rate_plans: true,
        promo_codes: [' APP10 ', ''],
      }),
    ).toEqual({ excludeRatePlans: [], promoCodes: ['APP10'] });
  });

  it('allows only a configured code, case-insensitively, in the hotel spelling', () => {
    const settings = { excludeRatePlans: [], promoCodes: ['APP10'] };

    expect(allowedPromoCode(settings, ' app10 ')).toBe('APP10');
    expect(allowedPromoCode(settings, '5STAR')).toBeNull();
    expect(allowedPromoCode(settings, 'Haven26')).toBeNull();
    expect(allowedPromoCode(settings, '')).toBeNull();
    expect(allowedPromoCode(settings, undefined)).toBeNull();
    expect(
      allowedPromoCode({ excludeRatePlans: [], promoCodes: [] }, 'APP10'),
    ).toBeNull();
  });

  it('keeps a row the public call also listed as public', () => {
    const merged = mergePromoRows(
      [row('default', '100', [159, 169])],
      [
        row('default', '100', [159, 169], { promoCode: 'APP10' }),
        promoRow('500', [143, 152]),
      ],
    );

    expect(merged.map((r) => [r.roomRateID, r.promoCode])).toEqual([
      ['100', undefined],
      ['500', 'APP10'],
    ]);
  });

  it('picks the promo plan when it is the single lowest rate', () => {
    const selection = selectPublicRatePlan(
      [
        row('default', '100', [159, 169]),
        row('Weekday Savings', '200', [150, 150]),
        promoRow('500', [143.1, 152.1]),
      ],
      STAY,
      NO_EXCLUSIONS,
    );

    expect(selection?.row.roomRateID).toBe('500');
    expect(selection?.promoCode).toBe('APP10');
    expect(selection?.standardTotal).toBe(328);
    expect(selection?.bestPromoOffer?.row.roomRateID).toBe('500');
  });

  it('keeps the public plan when it is lower, so discounts never stack', () => {
    const selection = selectPublicRatePlan(
      [
        row('default', '100', [159, 169]),
        row('Weekday Savings', '200', [135.15, 143.65]),
        promoRow('500', [143.1, 152.1]),
      ],
      STAY,
      NO_EXCLUSIONS,
    );

    expect(selection?.row.ratePlanNamePublic).toBe('Weekday Savings');
    expect(selection?.promoCode).toBeNull();
    expect(selection?.bestPromoOffer?.row.ratePlanNamePublic).toBe(
      'Black & Gold',
    );
  });

  it('gives a tie to the public plan', () => {
    const selection = selectPublicRatePlan(
      [row('Weekday Savings', '200', [140, 140]), promoRow('5', [140, 140])],
      STAY,
      NO_EXCLUSIONS,
    );

    expect(selection?.row.roomRateID).toBe('200');
    expect(selection?.promoCode).toBeNull();
  });

  it('never picks a pricier promo plan by name', () => {
    const selection = selectPublicRatePlan(
      [row('default', '100', [100, 100]), promoRow('500', [120, 120])],
      STAY,
      { ...NO_EXCLUSIONS, preferredRatePlanName: 'Black & Gold' },
    );

    expect(selection?.row.roomRateID).toBe('100');
  });

  it('never treats a promo row named default as the standard rate', () => {
    const selection = selectPublicRatePlan(
      [promoRow('500', [90, 90], 'default')],
      STAY,
      NO_EXCLUSIONS,
    );

    expect(selection?.isDefault).toBe(false);
    expect(selection?.standardTotal).toBeNull();
  });
});
