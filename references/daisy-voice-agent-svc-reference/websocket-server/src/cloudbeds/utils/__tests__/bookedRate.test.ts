/* global describe, expect, it */
import { CloudbedsReservationWithRateDetails } from '@/cloudbeds/types';
import {
  cloudbedsRoomRatePlan,
  toBookedRate,
} from '@/cloudbeds/utils/bookedRate';

const NON_REFUNDABLE =
  'Cyber November Deal: Save 40% at the Marlo Solvang (Non-Refundable)';

describe('cloudbedsRoomRatePlan', () => {
  it("takes the plan's public name, not its private one", () => {
    expect(
      cloudbedsRoomRatePlan({
        roomTypeName: 'Deluxe Queen',
        rateName: 'Deluxe Queen (Weekday Savings)',
        ratePlanNamePublic: 'Weekday Savings ',
        ratePlanNamePrivate: 'TEST Weekday Savings 15pct Sun-Thu',
      }),
    ).toBe('Weekday Savings');
  });

  it('single-spaces the public name', () => {
    expect(
      cloudbedsRoomRatePlan({
        roomTypeName: 'Skagen Sol King',
        ratePlanNamePublic: 'Book Now, Pay Now  - Non Refundable',
      }),
    ).toBe('Book Now, Pay Now - Non Refundable');
  });

  it('reads the plan out of rateName when the public name is not sent', () => {
    expect(
      cloudbedsRoomRatePlan({
        roomTypeName: 'Skagen Sol King',
        rateName: `Skagen Sol King (${NON_REFUNDABLE})`,
      }),
    ).toBe(NON_REFUNDABLE);
  });

  it('is null on the base rate (rateName is the room type alone)', () => {
    expect(
      cloudbedsRoomRatePlan({
        roomTypeName: 'Skagen Sol King',
        rateName: 'Skagen Sol King',
        ratePlanNamePublic: null,
      }),
    ).toBeNull();
  });

  it('takes a rateName in another form as it is', () => {
    expect(
      cloudbedsRoomRatePlan({
        roomTypeName: 'Skagen Sol King',
        rateName: 'Group block  rate',
      }),
    ).toBe('Group block rate');
  });

  it.each([
    ['no room type name', undefined],
    ['a room type name that does not start it', 'Deluxe Queen Room'],
  ])(
    'is undefined for a "<room> (<plan>)" rateName with %s, rather than the whole name',
    (_label, roomTypeName) => {
      expect(
        cloudbedsRoomRatePlan({
          roomTypeName,
          rateName: 'Deluxe Queen (Non-refundable)',
          ratePlanNamePublic: null,
        }),
      ).toBeUndefined();
    },
  );

  it('is undefined when Cloudbeds names no rate', () => {
    expect(
      cloudbedsRoomRatePlan({ roomTypeName: 'Skagen Sol King' }),
    ).toBeUndefined();
    expect(
      cloudbedsRoomRatePlan({
        roomTypeName: 'Skagen Sol King',
        rateName: ' ',
        ratePlanNamePublic: null,
      }),
    ).toBeUndefined();
  });
});

describe('toBookedRate', () => {
  const reservation = (
    overrides: Partial<CloudbedsReservationWithRateDetails> = {},
  ): CloudbedsReservationWithRateDetails => ({
    reservationID: '7000000000001',
    status: 'confirmed',
    total: 474.54,
    balance: 0,
    balanceDetailed: { grandTotal: 474.54, paid: 474.54 },
    rooms: [
      {
        roomTypeName: 'Skagen Sol King',
        rateID: '64997243080853',
        rateName: `Skagen Sol King (${NON_REFUNDABLE})`,
        ratePlanNamePublic: NON_REFUNDABLE,
      },
    ],
    ...overrides,
  });

  it("maps each room's plan and the booking's money", () => {
    expect(toBookedRate(reservation())).toEqual({
      ratePlans: [NON_REFUNDABLE],
      total: 474.54,
      paid: 474.54,
      balance: 0,
    });
  });

  it('reads amounts sent as strings, rounded to cents, and falls back to grandTotal', () => {
    expect(
      toBookedRate(
        reservation({
          total: undefined,
          balance: '120',
          balanceDetailed: { grandTotal: '508.86', paid: '388.856' },
        }),
      ),
    ).toEqual({
      ratePlans: [NON_REFUNDABLE],
      total: 508.86,
      paid: 388.86,
      balance: 120,
    });
  });

  it('leaves out amounts Cloudbeds did not send or that are not numbers', () => {
    expect(
      toBookedRate(
        reservation({
          total: '',
          balance: 'n/a',
          balanceDetailed: undefined,
        }),
      ),
    ).toEqual({ ratePlans: [NON_REFUNDABLE] });
  });

  it('lists every room, null for one on the base rate', () => {
    expect(
      toBookedRate(
        reservation({
          rooms: [
            { roomTypeName: 'Deluxe Queen', ratePlanNamePublic: 'Book Direct' },
            {
              roomTypeName: 'Skagen Sol King',
              rateName: 'Skagen Sol King',
              ratePlanNamePublic: null,
            },
          ],
        }),
      ).ratePlans,
    ).toEqual(['Book Direct', null]);
  });

  it('leaves out ratePlans when a rateName keeps a bracketed plan it could not split', () => {
    expect(
      toBookedRate(
        reservation({
          rooms: [
            {
              roomTypeName: 'Deluxe Queen Room',
              rateName: 'Deluxe Queen (Non-refundable)',
            },
          ],
        }),
      ),
    ).not.toHaveProperty('ratePlans');
  });

  it("leaves out ratePlans when any room's plan can't be read, or there are no rooms", () => {
    expect(
      toBookedRate(
        reservation({
          rooms: [
            { roomTypeName: 'Deluxe Queen', ratePlanNamePublic: 'Book Direct' },
            { roomTypeName: 'Skagen Sol King' },
          ],
        }),
      ),
    ).toEqual({ total: 474.54, paid: 474.54, balance: 0 });
    expect(toBookedRate(reservation({ rooms: [] }))).not.toHaveProperty(
      'ratePlans',
    );
  });
});
