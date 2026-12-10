/* global beforeEach, describe, expect, it, jest */
jest.mock('@/utils/kpiLogger', () => ({
  ...jest.requireActual('@/utils/kpiLogger'),
  logKpi: jest.fn(),
}));

import { toBookedRate } from '@/cloudbeds/utils/bookedRate';
import { ReservationStatus } from '@/dtos/enum/ReservationStatus';
import { SessionType } from '@/dtos/enum/SessionType';
import {
  assertGuestMayChangeRatePlanBooking,
  nonRefundableRatePlanRefusal,
} from '@/services/roomReservation/nonRefundableRatePlanGuard';
import { PmsProvider } from '@/types/enums';
import { RateCodeConfig } from '@/types/hotelConfiguration';
import { KpiStat, logKpi } from '@/utils/kpiLogger';

const FULL_DEPOSIT = {
  public_rate_plans: true,
  full_deposit: ['BOOK NOW, PAY NOW - NON REFUNDABLE'],
};
const booking = (
  status: ReservationStatus,
  rateCode: string | null = 'Book Now, Pay Now  - Non Refundable',
  pmsProvider: PmsProvider = PmsProvider.CLOUDBEDS,
) => ({
  status,
  rate_code: rateCode,
  hotel: { id: 'hotel-1', pms_provider: pmsProvider },
});

describe('nonRefundableRatePlanRefusal', () => {
  it('refuses a guest cancel of an active booking on a full_deposit plan', () => {
    expect(
      nonRefundableRatePlanRefusal(
        booking(ReservationStatus.ACTIVE),
        FULL_DEPOSIT,
        'cancel',
      ),
    ).toBe(
      "This booking is on a non-refundable rate ('Book Now, Pay Now - Non Refundable'), so it can't be cancelled here; the manager handles changes.",
    );
  });

  it('lets an unpaid booking be dropped, but not changed', () => {
    expect(
      nonRefundableRatePlanRefusal(
        booking(ReservationStatus.INACTIVE),
        FULL_DEPOSIT,
        'cancel',
      ),
    ).toBeNull();
    expect(
      nonRefundableRatePlanRefusal(
        booking(ReservationStatus.INACTIVE),
        FULL_DEPOSIT,
        'modify',
      ),
    ).toBe(
      "This booking is on a non-refundable rate ('Book Now, Pay Now - Non Refundable'), so it can't be changed here; the manager handles changes.",
    );
  });

  it.each([
    [
      'another plan',
      booking(ReservationStatus.ACTIVE, 'Book Direct'),
      FULL_DEPOSIT,
    ],
    ['no plan', booking(ReservationStatus.ACTIVE, null), FULL_DEPOSIT],
    [
      'a hotel without full_deposit',
      booking(ReservationStatus.ACTIVE),
      { public_rate_plans: true },
    ],
    ['no rate_code_config', booking(ReservationStatus.ACTIVE), null],
  ])('never refuses %s', (_label, reservation, rateCodeConfig) => {
    expect(
      nonRefundableRatePlanRefusal(reservation, rateCodeConfig, 'cancel'),
    ).toBeNull();
    expect(
      nonRefundableRatePlanRefusal(reservation, rateCodeConfig, 'modify'),
    ).toBeNull();
  });
});

describe('assertGuestMayChangeRatePlanBooking for a Cloudbeds booking made outside Daisy', () => {
  const MARLO = {
    public_rate_plans: true,
    full_deposit: [
      'BOOK NOW, PAY NOW - NON REFUNDABLE',
      'CYBER NOVEMBER DEAL: SAVE 40% AT THE MARLO SOLVANG (NON-REFUNDABLE)',
    ],
  };
  const websiteBooking = (
    status = ReservationStatus.ACTIVE,
    pmsProvider: PmsProvider = PmsProvider.CLOUDBEDS,
  ) => ({
    status,
    // An EXTERNAL Cloudbeds booking's rate_code is its room type id.
    rate_code: '77471000662212',
    type: SessionType.EXTERNAL,
    external_id: '7000000000001',
    hotel: { id: 'hotel-1', pms_provider: pmsProvider },
  });
  const configService = (rateCodeConfig: RateCodeConfig | null) => ({
    getHotelConfigurationByHotelId: jest
      .fn()
      .mockResolvedValue({ rate_code_config: rateCodeConfig }),
  });
  const bookedOn = (...ratePlans: (string | null)[]) =>
    jest.fn().mockResolvedValue({ ratePlans, total: 474.54 });

  it("refuses a cancel when a room's booked plan is a full_deposit plan, whatever its case and spacing", async () => {
    const readBookedRate = bookedOn(
      'Book Direct',
      'Cyber November Deal: Save 40% at the Marlo  Solvang (Non-Refundable)',
    );

    await expect(
      assertGuestMayChangeRatePlanBooking(
        websiteBooking(),
        configService(MARLO),
        'cancel',
        readBookedRate,
      ),
    ).rejects.toThrow(
      "This booking is on a non-refundable rate ('Cyber November Deal: Save 40% at the Marlo Solvang (Non-Refundable)'), so it can't be cancelled here; the manager handles changes.",
    );
    expect(readBookedRate).toHaveBeenCalledTimes(1);
  });

  it('refuses a change the same way', async () => {
    await expect(
      assertGuestMayChangeRatePlanBooking(
        websiteBooking(),
        configService(MARLO),
        'modify',
        bookedOn('Book Now, Pay Now - Non Refundable'),
      ),
    ).rejects.toThrow(
      "This booking is on a non-refundable rate ('Book Now, Pay Now - Non Refundable'), so it can't be changed here; the manager handles changes.",
    );
  });

  it.each([
    ['Book Direct', ['Book Direct']],
    ['the standard rate', [null]],
  ])('allows a booking on %s', async (_label, ratePlans) => {
    await expect(
      assertGuestMayChangeRatePlanBooking(
        websiteBooking(),
        configService(MARLO),
        'cancel',
        bookedOn(...ratePlans),
      ),
    ).resolves.toBeUndefined();
  });

  it.each([
    ['Cloudbeds fails', jest.fn().mockRejectedValue(new Error('timed out'))],
    [
      'Cloudbeds does not return the booking',
      jest.fn().mockResolvedValue(undefined),
    ],
    [
      "a room's plan can't be read",
      jest.fn().mockResolvedValue({ total: 474.54 }),
    ],
  ])(
    'refuses when the rate cannot be confirmed (%s)',
    async (_label, readBookedRate) => {
      await expect(
        assertGuestMayChangeRatePlanBooking(
          websiteBooking(),
          configService(MARLO),
          'cancel',
          readBookedRate,
        ),
      ).rejects.toThrow(
        "This booking's rate couldn't be confirmed, so it can't be cancelled here; the manager handles changes.",
      );
    },
  );

  it("refuses when a room's rateName keeps a bracketed plan Daisy could not split", async () => {
    const readBookedRate = jest.fn().mockResolvedValue(
      toBookedRate({
        reservationID: '7000000000001',
        total: 474.54,
        rooms: [
          { rateName: 'Deluxe Queen (Non-refundable)' },
          {
            roomTypeName: 'Deluxe Queen Room',
            rateName: 'Deluxe Queen (Non-refundable)',
          },
        ],
      }),
    );

    await expect(
      assertGuestMayChangeRatePlanBooking(
        websiteBooking(),
        configService(MARLO),
        'cancel',
        readBookedRate,
      ),
    ).rejects.toThrow(
      "This booking's rate couldn't be confirmed, so it can't be cancelled here; the manager handles changes.",
    );
  });

  it('refuses when no reader is given', async () => {
    await expect(
      assertGuestMayChangeRatePlanBooking(
        websiteBooking(),
        configService(MARLO),
        'cancel',
      ),
    ).rejects.toThrow("This booking's rate couldn't be confirmed");
  });

  it.each([
    ['a hotel without full_deposit (Gather)', { public_rate_plans: true }],
    ['a hotel without rate_code_config', null],
    [
      'an empty full_deposit list',
      { public_rate_plans: true, full_deposit: [] },
    ],
  ])(
    'never reads the rate for %s',
    async (_label, rateCodeConfig: RateCodeConfig | null) => {
      const readBookedRate = jest.fn();

      await expect(
        assertGuestMayChangeRatePlanBooking(
          websiteBooking(),
          configService(rateCodeConfig),
          'cancel',
          readBookedRate,
        ),
      ).resolves.toBeUndefined();
      expect(readBookedRate).not.toHaveBeenCalled();
    },
  );

  it('lets an unconfirmed (not active) booking be dropped without reading the rate', async () => {
    const readBookedRate = jest.fn();

    await expect(
      assertGuestMayChangeRatePlanBooking(
        websiteBooking(ReservationStatus.INACTIVE),
        configService(MARLO),
        'cancel',
        readBookedRate,
      ),
    ).resolves.toBeUndefined();
    expect(readBookedRate).not.toHaveBeenCalled();
  });

  it('leaves other PMSs alone', async () => {
    const hotelConfigurationService = configService(MARLO);
    const readBookedRate = jest.fn();

    await expect(
      assertGuestMayChangeRatePlanBooking(
        websiteBooking(ReservationStatus.ACTIVE, PmsProvider.STAYNTOUCH),
        hotelConfigurationService,
        'cancel',
        readBookedRate,
      ),
    ).resolves.toBeUndefined();
    expect(
      hotelConfigurationService.getHotelConfigurationByHotelId,
    ).not.toHaveBeenCalled();
    expect(readBookedRate).not.toHaveBeenCalled();
  });
});

describe('assertGuestMayChangeRatePlanBooking for a Mews booking', () => {
  const LEIPZIGER = {
    full_deposit: [
      'Nicht Erstattbar',
      'Nicht erstattbar - inkl. Frühstück',
      'OTA Nicht Erstattbar',
    ],
  };
  // A Mews booking Daisy made stores the rate's short code (or its id), never its name.
  const mewsBooking = (
    status = ReservationStatus.ACTIVE,
    type: SessionType = SessionType.EMAIL,
  ) => ({
    status,
    rate_code: 'NE',
    type,
    external_id: 'mews-reservation-1',
    hotel: { id: 'hotel-1', pms_provider: PmsProvider.MEWS },
  });
  const configService = (rateCodeConfig: RateCodeConfig | null) => ({
    getHotelConfigurationByHotelId: jest
      .fn()
      .mockResolvedValue({ rate_code_config: rateCodeConfig }),
  });
  const bookedOn = (...ratePlans: (string | null)[]) =>
    jest.fn().mockResolvedValue({ ratePlans });

  it.each([SessionType.EMAIL, SessionType.EXTERNAL])(
    'refuses a cancel of a %s booking whose Mews rate is a full_deposit plan, read from Mews',
    async (type) => {
      const readBookedRate = bookedOn('Nicht Erstattbar ');

      await expect(
        assertGuestMayChangeRatePlanBooking(
          mewsBooking(ReservationStatus.ACTIVE, type),
          configService(LEIPZIGER),
          'cancel',
          readBookedRate,
        ),
      ).rejects.toThrow(
        "This booking is on a non-refundable rate ('Nicht Erstattbar'), so it can't be cancelled here; the manager handles changes.",
      );
      expect(readBookedRate).toHaveBeenCalledTimes(1);
    },
  );

  it('refuses a change the same way', async () => {
    await expect(
      assertGuestMayChangeRatePlanBooking(
        mewsBooking(),
        configService(LEIPZIGER),
        'modify',
        bookedOn('Nicht erstattbar - inkl. Frühstück'),
      ),
    ).rejects.toThrow(
      "This booking is on a non-refundable rate ('Nicht erstattbar - inkl. Frühstück'), so it can't be changed here; the manager handles changes.",
    );
  });

  it('allows a booking on a refundable rate', async () => {
    await expect(
      assertGuestMayChangeRatePlanBooking(
        mewsBooking(),
        configService(LEIPZIGER),
        'cancel',
        bookedOn('Fully Flexible'),
      ),
    ).resolves.toBeUndefined();
  });

  it('matches a full_deposit list of Mews short codes, naming the rate', async () => {
    const readBookedRate = jest.fn().mockResolvedValue({
      ratePlans: ['Nicht Erstattbar '],
      rateCodes: ['NE'],
    });

    await expect(
      assertGuestMayChangeRatePlanBooking(
        mewsBooking(),
        configService({ full_deposit: ['NE', 'NeiF', 'ONE'] }),
        'cancel',
        readBookedRate,
      ),
    ).rejects.toThrow(
      "This booking is on a non-refundable rate ('Nicht Erstattbar'), so it can't be cancelled here; the manager handles changes.",
    );
  });

  it('allows a rate whose short code is not listed', async () => {
    await expect(
      assertGuestMayChangeRatePlanBooking(
        mewsBooking(),
        configService({ full_deposit: ['NE', 'NeiF', 'ONE'] }),
        'cancel',
        jest.fn().mockResolvedValue({
          ratePlans: ['Fully Flexible'],
          rateCodes: ['FF'],
        }),
      ),
    ).resolves.toBeUndefined();
  });

  it.each([
    ['Mews fails', jest.fn().mockRejectedValue(new Error('timed out'))],
    [
      'Mews does not return the booking',
      jest.fn().mockResolvedValue(undefined),
    ],
    ['the rate is not an active Mews rate', jest.fn().mockResolvedValue({})],
  ])(
    'refuses when the rate cannot be confirmed (%s)',
    async (_label, readBookedRate) => {
      await expect(
        assertGuestMayChangeRatePlanBooking(
          mewsBooking(),
          configService(LEIPZIGER),
          'cancel',
          readBookedRate,
        ),
      ).rejects.toThrow(
        "This booking's rate couldn't be confirmed, so it can't be cancelled here; the manager handles changes.",
      );
    },
  );

  it('never reads the rate for a hotel without full_deposit', async () => {
    const readBookedRate = jest.fn();

    await expect(
      assertGuestMayChangeRatePlanBooking(
        mewsBooking(),
        configService(null),
        'cancel',
        readBookedRate,
      ),
    ).resolves.toBeUndefined();
    expect(readBookedRate).not.toHaveBeenCalled();
  });

  describe('KPIs', () => {
    beforeEach(() => (logKpi as jest.Mock).mockClear());

    it.each([
      [
        'allowed',
        bookedOn('Fully Flexible'),
        KpiStat.PmsBookingNonRefundableGuardAllowed,
      ],
      [
        'refused',
        bookedOn('Nicht Erstattbar'),
        KpiStat.PmsBookingNonRefundableGuardRefused,
      ],
      [
        'unconfirmed',
        jest.fn().mockRejectedValue(new Error('timed out')),
        KpiStat.PmsBookingNonRefundableGuardUnconfirmed,
      ],
    ])('counts a %s decision once', async (_label, readBookedRate, stat) => {
      await assertGuestMayChangeRatePlanBooking(
        mewsBooking(),
        configService(LEIPZIGER),
        'cancel',
        readBookedRate,
      ).catch(() => undefined);

      expect(logKpi).toHaveBeenCalledTimes(1);
      expect(logKpi).toHaveBeenCalledWith(
        expect.objectContaining({
          stat,
          value: 1,
          contextId: 'mews-reservation-1',
        }),
      );
    });

    it('counts nothing at a hotel without full_deposit', async () => {
      await assertGuestMayChangeRatePlanBooking(
        mewsBooking(),
        configService(null),
        'cancel',
        jest.fn(),
      );
      expect(logKpi).not.toHaveBeenCalled();
    });
  });
});
