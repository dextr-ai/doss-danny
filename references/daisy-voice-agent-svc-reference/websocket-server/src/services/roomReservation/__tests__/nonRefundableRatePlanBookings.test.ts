/* global beforeEach, describe, expect, it */
import { CancellationSource } from '@/dtos/enum/CancellationSource';
import { ReservationStatus } from '@/dtos/enum/ReservationStatus';
import { installPgMemTestContext } from '@/test/db/createPgMemTestContext';
import { RESERVATION_FLOW_FIXTURE_IDS } from '@/test/fixtures/reservationFlowFixture';
import {
  defaultStayDates,
  seedReservation,
} from '@/test/fixtures/reservationSeedFixture';
import { createTestRoomReservationService } from '@/test/stubs/createTestRoomReservationService';
import { StubPmsReservationService } from '@/test/stubs/StubPmsReservationService';
import { PmsProvider } from '@/types/enums';
import dayjs from 'dayjs';
import { RoomReservationService } from '../roomReservationService';

const PAY_NOW = 'Book Now, Pay Now  - Non Refundable';

describe('RoomReservationService guest cancel and change - Cloudbeds full_deposit rate plans', () => {
  const ctx = installPgMemTestContext();
  let service: RoomReservationService;
  let pmsReservationService: StubPmsReservationService;

  const setHotel = async (
    pmsProvider: PmsProvider,
    rateCodeConfig: Record<string, unknown> | null,
  ) => {
    await ctx
      .knex('hotels')
      .where({ id: RESERVATION_FLOW_FIXTURE_IDS.hotelId })
      .update({ pms_provider: pmsProvider });
    await ctx
      .knex('hotel_configurations')
      .where({ hotel_id: RESERVATION_FLOW_FIXTURE_IDS.hotelId })
      .update({
        rate_code_config: rateCodeConfig
          ? JSON.stringify(rateCodeConfig)
          : null,
      });
  };

  const seedBooking = async (
    rateCode: string | null,
    status = ReservationStatus.ACTIVE,
  ) => {
    const fixture = await seedReservation(ctx.knex, {
      ...defaultStayDates(),
      firstName: 'Jamie',
      lastName: 'Rivera',
    });
    await ctx
      .knex('reservations')
      .where({ id: fixture.reservationId })
      .update({ rate_code: rateCode, status });
    return fixture;
  };

  const FULL_DEPOSIT_CONFIG = {
    public_rate_plans: true,
    full_deposit: ['BOOK NOW, PAY NOW - NON REFUNDABLE'],
  };
  const CHANGE_REFUSAL =
    "This booking is on a non-refundable rate ('Book Now, Pay Now - Non Refundable'), so it can't be changed here; the manager handles changes.";

  const modify = (bookingId: string) =>
    service.modifyReservation(
      {
        booking_id: bookingId,
        check_in: dayjs().add(5, 'day').format('YYYY-MM-DD'),
        check_out: dayjs().add(7, 'day').format('YYYY-MM-DD'),
        caller_phone_number: '+15550001111',
      },
      '+15550001111',
      RESERVATION_FLOW_FIXTURE_IDS.assistantPhoneNumber,
    );

  const checkNewDates = (bookingId: string) =>
    service.checkAvailabilityForModificationLite(
      {
        booking_id: bookingId,
        check_in: dayjs().add(5, 'day').format('YYYY-MM-DD'),
        check_out: dayjs().add(7, 'day').format('YYYY-MM-DD'),
        caller_phone_number: '+15550001111',
      },
      RESERVATION_FLOW_FIXTURE_IDS.assistantPhoneNumber,
    );

  /** The error a call ends with, or null when it succeeds. */
  const errorOf = (promise: Promise<unknown>) =>
    promise.then(
      () => null,
      (error: Error) => error.message,
    );

  const statusOf = async (reservationId: string) =>
    (await ctx.knex('reservations').where({ id: reservationId }).first())
      .status;

  beforeEach(() => {
    pmsReservationService = new StubPmsReservationService();
    service = createTestRoomReservationService({
      knex: ctx.knex,
      externalStubs: { pmsReservationService },
    }).service;
  });

  it('refuses a guest cancel of a booking on a full_deposit plan, before touching Cloudbeds', async () => {
    await setHotel(PmsProvider.CLOUDBEDS, {
      public_rate_plans: true,
      full_deposit: ['BOOK NOW, PAY NOW - NON REFUNDABLE'],
    });
    const fixture = await seedBooking(PAY_NOW);

    await expect(
      service.cancelReservation(
        fixture.bookingId,
        CancellationSource.CUSTOMER,
        undefined,
        'Change of plans',
        fixture.hotelId,
      ),
    ).rejects.toThrow(
      "This booking is on a non-refundable rate ('Book Now, Pay Now - Non Refundable'), so it can't be cancelled here; the manager handles changes.",
    );

    expect(pmsReservationService.cancelReservation).not.toHaveBeenCalled();
    expect(await statusOf(fixture.reservationId)).toBe(
      ReservationStatus.ACTIVE,
    );
  });

  it('lets the guest cancel a booking on any other plan', async () => {
    await setHotel(PmsProvider.CLOUDBEDS, {
      public_rate_plans: true,
      full_deposit: ['BOOK NOW, PAY NOW - NON REFUNDABLE'],
    });
    const fixture = await seedBooking('Book Direct');

    const { reservationCancelResult } = await service.cancelReservation(
      fixture.bookingId,
      CancellationSource.CUSTOMER,
      undefined,
      'Change of plans',
      fixture.hotelId,
    );

    expect(pmsReservationService.cancelReservation).toHaveBeenCalledTimes(1);
    expect(reservationCancelResult.status).toBe(ReservationStatus.CANCELLED);
  });

  it('still lets the hotel side (PMS) cancel a full_deposit booking', async () => {
    await setHotel(PmsProvider.CLOUDBEDS, {
      public_rate_plans: true,
      full_deposit: ['BOOK NOW, PAY NOW - NON REFUNDABLE'],
    });
    const fixture = await seedBooking(PAY_NOW);

    const { reservationCancelResult } = await service.cancelReservation(
      fixture.bookingId,
      CancellationSource.PMS,
      undefined,
      'Cancelled in Cloudbeds',
      fixture.hotelId,
    );

    expect(reservationCancelResult.status).toBe(ReservationStatus.CANCELLED);
  });

  it('a Cloudbeds hotel without full_deposit (Gather) cancels as before', async () => {
    await setHotel(PmsProvider.CLOUDBEDS, { public_rate_plans: true });
    const fixture = await seedBooking(PAY_NOW);

    const { reservationCancelResult } = await service.cancelReservation(
      fixture.bookingId,
      CancellationSource.CUSTOMER,
      undefined,
      'Change of plans',
      fixture.hotelId,
    );

    expect(pmsReservationService.cancelReservation).toHaveBeenCalledTimes(1);
    expect(reservationCancelResult.status).toBe(ReservationStatus.CANCELLED);
  });

  it('a StayNTouch booking on a full_deposit rate code (ADVP) cancels as before', async () => {
    await setHotel(PmsProvider.STAYNTOUCH, {
      allowed: ['BAR'],
      full_deposit: ['ADVP'],
    });
    const fixture = await seedBooking('ADVP');

    const { reservationCancelResult } = await service.cancelReservation(
      fixture.bookingId,
      CancellationSource.CUSTOMER,
      undefined,
      'Change of plans',
      fixture.hotelId,
    );

    expect(pmsReservationService.cancelReservation).toHaveBeenCalledTimes(1);
    expect(reservationCancelResult.status).toBe(ReservationStatus.CANCELLED);
  });

  it('an unpaid (inactive) full_deposit booking can still be dropped by the guest', async () => {
    await setHotel(PmsProvider.CLOUDBEDS, {
      public_rate_plans: true,
      full_deposit: ['BOOK NOW, PAY NOW - NON REFUNDABLE'],
    });
    const fixture = await seedBooking(PAY_NOW, ReservationStatus.INACTIVE);

    const { reservationCancelResult } = await service.cancelReservation(
      fixture.bookingId,
      CancellationSource.CUSTOMER,
      undefined,
      'Change of plans',
      fixture.hotelId,
    );

    expect(pmsReservationService.cancelReservation).not.toHaveBeenCalled();
    expect(reservationCancelResult.status).toBe(ReservationStatus.CANCELLED);
  });

  describe('guest change of dates or room', () => {
    it.each([ReservationStatus.ACTIVE, ReservationStatus.INACTIVE])(
      'refuses to change a %s booking on a full_deposit plan, before touching Cloudbeds',
      async (status) => {
        await setHotel(PmsProvider.CLOUDBEDS, FULL_DEPOSIT_CONFIG);
        const fixture = await seedBooking(PAY_NOW, status);

        await expect(modify(fixture.bookingId)).rejects.toThrow(CHANGE_REFUSAL);
        await expect(checkNewDates(fixture.bookingId)).rejects.toThrow(
          CHANGE_REFUSAL,
        );

        expect(pmsReservationService.modifyReservation).not.toHaveBeenCalled();
        const row = await ctx
          .knex('reservations')
          .where({ id: fixture.reservationId })
          .first();
        expect(row.status).toBe(status);
        expect(dayjs(row.check_in).format('YYYY-MM-DD')).toBe(fixture.checkIn);
      },
    );

    it.each([
      [
        'a Cloudbeds booking on another plan',
        PmsProvider.CLOUDBEDS,
        FULL_DEPOSIT_CONFIG,
        'Book Direct',
      ],
      [
        'a Cloudbeds hotel without full_deposit (Gather)',
        PmsProvider.CLOUDBEDS,
        { public_rate_plans: true },
        PAY_NOW,
      ],
      [
        'a StayNTouch booking on a full_deposit rate code (ADVP)',
        PmsProvider.STAYNTOUCH,
        { allowed: ['BAR'], full_deposit: ['ADVP'] },
        'ADVP',
      ],
    ])(
      'does not refuse %s',
      async (_label, pmsProvider, rateCodeConfig, rateCode) => {
        await setHotel(pmsProvider, rateCodeConfig);
        const fixture = await seedBooking(rateCode);

        const modifyError = await errorOf(modify(fixture.bookingId));
        const checkError = await errorOf(checkNewDates(fixture.bookingId));

        // No quote is seeded, so the change stops at the step after the guard.
        expect(modifyError).toContain('Quote not found');
        expect(checkError ?? '').not.toContain('non-refundable');
      },
    );
  });
});
