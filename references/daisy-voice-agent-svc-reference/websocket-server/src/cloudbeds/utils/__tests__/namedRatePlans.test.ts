/* global describe, expect, it */
import { CloudbedsRoomTypeRatePlan } from '@/cloudbeds/types';
import {
  findNamedRatePlan,
  findOfferedRatePlan,
  isFullDepositRatePlan,
  listPublicRatePlans,
  publicRatePlanSettings,
  ratePlanDisplayName,
  selectPublicRatePlan,
} from '@/cloudbeds/utils/selectPublicRatePlan';

// 2099-10-15 (Thursday) to 2099-10-17: two nights.
const STAY = { startDate: '2099-10-15', endDate: '2099-10-17' };

// Cloudbeds spells The Marlo's plans with stray spaces.
const BOOK_DIRECT = 'Book Direct ';
const PAY_NOW = 'Book Now, Pay Now  - Non Refundable';
const CYBER_30 = 'Cyber November Deal: Save 30% at the Marlo Solvang';
const CYBER_40 =
  'Cyber November Deal: Save 40% at the Marlo Solvang (Non-Refundable)';

function row(
  ratePlanNamePublic: string,
  roomRateID: string,
  nightlyRates: number[],
  overrides: Partial<CloudbedsRoomTypeRatePlan> = {},
): CloudbedsRoomTypeRatePlan {
  return {
    propertyID: '29996358426752',
    roomTypeID: '77471000662212',
    roomTypeName: 'Skagen Sol King',
    roomsAvailable: 2,
    roomRateID,
    ratePlanNamePublic,
    roomRateDetailed: nightlyRates.map((rate, index) => ({
      date: `2099-10-${15 + index}`,
      rate,
    })),
    ...overrides,
  };
}

const MARLO_ROWS = [
  row('default', '100', [119, 119]),
  row(PAY_NOW, '200', [95.2, 95.2]),
  row(BOOK_DIRECT, '300', [107.1, 107.1]),
  row('Wine Country Trail Ride', '400', [288, 288]),
  row(CYBER_30, '500', [83.3, 83.3]),
  row(CYBER_40, '600', [71.4, 71.4]),
];

const MARLO_SETTINGS = {
  excludeRatePlans: [],
  includeRatePlans: ['Book Direct', 'Book Now, Pay Now - Non Refundable'],
};

describe('publicRatePlanSettings with the named rate plan keys', () => {
  it('gives a hotel without the new keys exactly the settings it had (Gather)', () => {
    expect(
      publicRatePlanSettings({
        public_rate_plans: true,
        promo_codes: ['APP10'],
      }),
    ).toStrictEqual({ excludeRatePlans: [], promoCodes: ['APP10'] });
    expect(publicRatePlanSettings({ public_rate_plans: true })).toStrictEqual({
      excludeRatePlans: [],
      promoCodes: [],
    });
  });

  it('stays off for a StayNTouch config, full_deposit included', () => {
    expect(
      publicRatePlanSettings({ allowed: ['BAR'], full_deposit: ['ADVP'] }),
    ).toBeNull();
  });

  it('reads include_rate_plans, quote_all_rate_plans and full_deposit when set', () => {
    expect(
      publicRatePlanSettings({
        public_rate_plans: true,
        include_rate_plans: ['Book Direct'],
        quote_all_rate_plans: true,
        full_deposit: ['BOOK NOW, PAY NOW - NON REFUNDABLE'],
      }),
    ).toStrictEqual({
      excludeRatePlans: [],
      promoCodes: [],
      includeRatePlans: ['Book Direct'],
      quoteAllRatePlans: true,
      fullDepositRatePlans: ['BOOK NOW, PAY NOW - NON REFUNDABLE'],
    });
  });

  it('leaves out an empty list and a false switch', () => {
    expect(
      publicRatePlanSettings({
        public_rate_plans: true,
        include_rate_plans: [],
        quote_all_rate_plans: false,
        full_deposit: [],
      }),
    ).toStrictEqual({ excludeRatePlans: [], promoCodes: [] });
  });
});

describe('include_rate_plans', () => {
  it('quotes only the listed plans, matching case and stray spaces, and keeps the standard total', () => {
    const selection = selectPublicRatePlan(MARLO_ROWS, STAY, MARLO_SETTINGS);

    expect(selection?.row.ratePlanNamePublic).toBe(PAY_NOW);
    expect(selection?.total).toBe(190.4);
    expect(selection?.standardTotal).toBe(238);
  });

  it('matches names with colons, percent signs and brackets, so new plans need config only', () => {
    const listed = listPublicRatePlans(MARLO_ROWS, STAY, {
      excludeRatePlans: [],
      includeRatePlans: [
        'book direct',
        ' Cyber November Deal:  Save 30% at the Marlo Solvang ',
        'CYBER NOVEMBER DEAL: SAVE 40% AT THE MARLO SOLVANG (NON-REFUNDABLE)',
      ],
    });

    expect(listed.map((plan) => plan.row.roomRateID)).toEqual([
      '600',
      '500',
      '300',
    ]);
  });

  it('still applies exclude_rate_plans', () => {
    const listed = listPublicRatePlans(MARLO_ROWS, STAY, {
      ...MARLO_SETTINGS,
      excludeRatePlans: ['Book Direct'],
    });

    expect(listed.map((plan) => plan.row.roomRateID)).toEqual(['200']);
  });

  it('leaves promo plans to promo_codes', () => {
    const promoRow = row('App Deal', '700', [50, 50], { promoCode: 'APP10' });

    const selection = selectPublicRatePlan(
      [...MARLO_ROWS, promoRow],
      STAY,
      MARLO_SETTINGS,
    );

    expect(selection?.row.roomRateID).toBe('700');
  });

  it('does not let the booking check find a plan the hotel no longer lists', () => {
    expect(
      findOfferedRatePlan(MARLO_ROWS, STAY, '400', MARLO_SETTINGS),
    ).toBeNull();
    expect(
      findOfferedRatePlan(MARLO_ROWS, STAY, '300', MARLO_SETTINGS)?.total,
    ).toBe(214.2);
  });
});

describe('the spacing rules of a hotel without the new keys are unchanged', () => {
  it('exclude_rate_plans still needs the inner spacing Cloudbeds uses', () => {
    const selection = selectPublicRatePlan(MARLO_ROWS, STAY, {
      excludeRatePlans: [
        'Book Now, Pay Now - Non Refundable',
        CYBER_30,
        CYBER_40,
      ],
    });

    expect(selection?.row.ratePlanNamePublic).toBe(PAY_NOW);
  });

  it('a preferred name with different inner spacing still falls back to the cheapest plan', () => {
    const selection = selectPublicRatePlan(MARLO_ROWS, STAY, {
      excludeRatePlans: [CYBER_30, CYBER_40],
      preferredRatePlanName: 'Book Now, Pay Now - Non Refundable',
    });

    expect(selection?.row.roomRateID).toBe('200');
    expect(
      selectPublicRatePlan(MARLO_ROWS, STAY, {
        excludeRatePlans: [CYBER_30, CYBER_40, PAY_NOW],
        preferredRatePlanName: 'Wine  Country Trail Ride',
      })?.row.roomRateID,
    ).toBe('300');
  });
});

describe('listPublicRatePlans', () => {
  it('lists every bookable candidate, cheapest first, with one standard total', () => {
    const listed = listPublicRatePlans(MARLO_ROWS, STAY, MARLO_SETTINGS);

    expect(
      listed.map((plan) => [plan.row.ratePlanNamePublic, plan.total]),
    ).toEqual([
      [PAY_NOW, 190.4],
      [BOOK_DIRECT, 214.2],
    ]);
    expect(listed.every((plan) => plan.standardTotal === 238)).toBe(true);
    expect(listed.every((plan) => plan.promoCode === null)).toBe(true);
  });

  it('leaves out a plan missing a night, and is empty when nothing can be booked', () => {
    const rows = [
      row('default', '100', [119, 119]),
      row(PAY_NOW, '200', [95.2]),
    ];

    expect(
      listPublicRatePlans(rows, STAY, MARLO_SETTINGS).map(
        (plan) => plan.row.roomRateID,
      ),
    ).toEqual([]);
  });
});

describe('findNamedRatePlan', () => {
  const listed = listPublicRatePlans(MARLO_ROWS, STAY, MARLO_SETTINGS);

  it('finds the plan the guest named, however it is spaced or cased', () => {
    expect(
      findNamedRatePlan(listed, 'book now, pay now - non refundable')?.row
        .roomRateID,
    ).toBe('200');
    expect(findNamedRatePlan(listed, 'Book Direct')?.row.roomRateID).toBe(
      '300',
    );
  });

  it('never returns another plan for a name that is not listed', () => {
    expect(findNamedRatePlan(listed, 'Wine Country Trail Ride')).toBeNull();
    expect(findNamedRatePlan(listed, 'Book')).toBeNull();
  });
});

describe('isFullDepositRatePlan', () => {
  // The config validator uppercases full_deposit.
  const fullDeposit = [
    'BOOK NOW, PAY NOW - NON REFUNDABLE',
    CYBER_40.toUpperCase(),
  ];

  it('matches the plan names case- and spacing-insensitively', () => {
    expect(isFullDepositRatePlan(fullDeposit, PAY_NOW)).toBe(true);
    expect(isFullDepositRatePlan(fullDeposit, ` ${CYBER_40} `)).toBe(true);
    expect(isFullDepositRatePlan(fullDeposit, BOOK_DIRECT)).toBe(false);
    expect(isFullDepositRatePlan(fullDeposit, CYBER_30)).toBe(false);
  });

  it('is false without a list or a plan name', () => {
    expect(isFullDepositRatePlan(undefined, PAY_NOW)).toBe(false);
    expect(isFullDepositRatePlan([], PAY_NOW)).toBe(false);
    expect(isFullDepositRatePlan(fullDeposit, null)).toBe(false);
    expect(isFullDepositRatePlan(fullDeposit, ' ')).toBe(false);
  });
});

describe('ratePlanDisplayName', () => {
  it('trims and single-spaces the name', () => {
    expect(ratePlanDisplayName(PAY_NOW)).toBe(
      'Book Now, Pay Now - Non Refundable',
    );
    expect(ratePlanDisplayName(BOOK_DIRECT)).toBe('Book Direct');
    expect(ratePlanDisplayName(CYBER_40)).toBe(CYBER_40);
  });
});
