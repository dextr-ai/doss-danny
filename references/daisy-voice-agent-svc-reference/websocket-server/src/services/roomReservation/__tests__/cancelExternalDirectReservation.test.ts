/* global beforeEach, describe, expect, it */
import { CancellationSource } from '@/dtos/enum/CancellationSource';
import { ReservationSource } from '@/dtos/enum/ReservationSource';
import { ReservationStatus } from '@/dtos/enum/ReservationStatus';
import { SessionType } from '@/dtos/enum/SessionType';
import { BadRequestError } from '@/errors/BadRequestError';
import { TelegramNotificationService } from '@/services/notification';
import { installPgMemTestContext } from '@/test/db/createPgMemTestContext';
import {
  EXTERNAL_DIRECT_FIXTURE_IDS,
  seedExternalDirectReservation,
} from '@/test/fixtures/externalDirectReservationFixture';
import { RESERVATION_FLOW_FIXTURE_IDS } from '@/test/fixtures/reservationFlowFixture';
import { createTestRoomReservationService } from '@/test/stubs/createTestRoomReservationService';
import { StubPmsReservationService } from '@/test/stubs/StubPmsReservationService';
import { PmsProvider } from '@/types/enums';
import { RoomReservationService } from '../roomReservationService';

describe('RoomReservationService.cancelReservation external direct website bookings', () => {
  const ctx = installPgMemTestContext();
  let service: RoomReservationService;
  let pmsReservationService: StubPmsReservationService;
  let telegramNotificationService: TelegramNotificationService;

  beforeEach(() => {
    pmsReservationService = new StubPmsReservationService();
    const bundle = createTestRoomReservationService({
      knex: ctx.knex,
      externalStubs: { pmsReservationService },
    });
    service = bundle.service;
    telegramNotificationService =
      bundle.externalStubs.telegramNotificationService;
  });

  it('cancels an active external direct reservation in PMS without updating local DB status', async () => {
    const fixture = await seedExternalDirectReservation(ctx.knex, {
      status: ReservationStatus.ACTIVE,
    });

    const result = await service.cancelReservation(
      fixture.externalId,
      CancellationSource.CUSTOMER,
      undefined,
      'Guest requested cancellation',
      fixture.hotelId,
    );

    expect(
      pmsReservationService.cancelExternalDirectReservation,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        id: fixture.reservationId,
        external_id: fixture.externalId,
        type: SessionType.EXTERNAL,
        reservation_source: ReservationSource.DIRECT_HOTEL_RESERVATION,
      }),
      'Guest requested cancellation',
    );
    expect(pmsReservationService.cancelReservation).not.toHaveBeenCalled();
    expect(result.errors).toEqual([]);
    expect(result.reservationCancelResult.status).toBe(
      ReservationStatus.ACTIVE,
    );

    const unchangedReservation = await ctx
      .knex('reservations')
      .where({ id: fixture.reservationId })
      .first();

    expect(unchangedReservation.status).toBe(ReservationStatus.ACTIVE);
    expect(unchangedReservation.previous_status).toBe(ReservationStatus.ACTIVE);
  });

  it('sends a telegram alert for customer-initiated active external direct cancellations', async () => {
    const fixture = await seedExternalDirectReservation(ctx.knex, {
      status: ReservationStatus.ACTIVE,
    });

    await service.cancelReservation(
      fixture.externalId,
      CancellationSource.CUSTOMER,
      undefined,
      undefined,
      fixture.hotelId,
    );

    expect(telegramNotificationService.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        recipient: '-1001234567890',
        content: expect.objectContaining({
          parseMode: 'MarkdownV2',
          message: expect.stringContaining('Booking Cancelled'),
        }),
      }),
    );
  });

  it('rejects cancellation when the external direct reservation is not active', async () => {
    await seedExternalDirectReservation(ctx.knex, {
      status: ReservationStatus.INACTIVE,
    });

    await expect(
      service.cancelReservation(
        EXTERNAL_DIRECT_FIXTURE_IDS.externalId,
        CancellationSource.SYSTEM,
        undefined,
        undefined,
        RESERVATION_FLOW_FIXTURE_IDS.hotelId,
      ),
    ).rejects.toThrow(
      'cancelExternalDirectReservation: Reservation 8018156056034 is not active. Cannot cancel',
    );

    expect(
      pmsReservationService.cancelExternalDirectReservation,
    ).not.toHaveBeenCalled();
  });

  it('rejects cancellation of third-party external reservations', async () => {
    await seedExternalDirectReservation(ctx.knex, {
      reservationSource: ReservationSource.THIRD_PARTY_RESERVATION,
      status: ReservationStatus.ACTIVE,
    });

    await expect(
      service.cancelReservation(
        EXTERNAL_DIRECT_FIXTURE_IDS.externalId,
        CancellationSource.CUSTOMER,
        undefined,
        undefined,
        RESERVATION_FLOW_FIXTURE_IDS.hotelId,
      ),
    ).rejects.toThrow(BadRequestError);

    expect(
      pmsReservationService.cancelExternalDirectReservation,
    ).not.toHaveBeenCalled();
  });
});

describe('RoomReservationService.cancelReservation external Cloudbeds bookings on full_deposit plans', () => {
  const ctx = installPgMemTestContext();
  let service: RoomReservationService;
  let pmsReservationService: StubPmsReservationService;

  const MARLO_RATE_CODE_CONFIG = {
    public_rate_plans: true,
    full_deposit: [
      'CYBER NOVEMBER DEAL: SAVE 40% AT THE MARLO SOLVANG (NON-REFUNDABLE)',
    ],
  };

  const seedCloudbedsWebsiteBooking = async (
    rateCodeConfig: Record<string, unknown> | null,
  ) => {
    const fixture = await seedExternalDirectReservation(ctx.knex, {
      status: ReservationStatus.ACTIVE,
    });
    await ctx
      .knex('hotels')
      .where({ id: fixture.hotelId })
      .update({ pms_provider: PmsProvider.CLOUDBEDS });
    await ctx
      .knex('reservations')
      .where({ id: fixture.reservationId })
      .update({ pms_provider: PmsProvider.CLOUDBEDS, room_id: 77471 });
    await ctx
      .knex('hotel_configurations')
      .where({ hotel_id: fixture.hotelId })
      .update({
        rate_code_config: rateCodeConfig
          ? JSON.stringify(rateCodeConfig)
          : null,
      });
    return fixture;
  };

  const bookedOn = (externalId: string, ratePlan: string | null) =>
    pmsReservationService.getBookedRates.mockResolvedValue(
      new Map([[externalId, { ratePlans: [ratePlan], total: 474.54 }]]),
    );

  const guestCancel = (fixture: { externalId: string; hotelId: string }) =>
    service.cancelReservation(
      fixture.externalId,
      CancellationSource.CUSTOMER,
      undefined,
      'Change of plans',
      fixture.hotelId,
    );

  beforeEach(() => {
    pmsReservationService = new StubPmsReservationService();
    service = createTestRoomReservationService({
      knex: ctx.knex,
      externalStubs: { pmsReservationService },
    }).service;
  });

  it('refuses a guest cancel of a website booking on a non-refundable plan', async () => {
    const fixture = await seedCloudbedsWebsiteBooking(MARLO_RATE_CODE_CONFIG);
    bookedOn(
      fixture.externalId,
      'Cyber November Deal: Save 40% at the Marlo Solvang (Non-Refundable)',
    );

    await expect(guestCancel(fixture)).rejects.toThrow(
      "This booking is on a non-refundable rate ('Cyber November Deal: Save 40% at the Marlo Solvang (Non-Refundable)'), so it can't be cancelled here; the manager handles changes.",
    );

    expect(pmsReservationService.getBookedRates).toHaveBeenCalledWith(
      expect.objectContaining({ id: fixture.hotelId }),
      [fixture.externalId],
    );
    expect(
      pmsReservationService.cancelExternalDirectReservation,
    ).not.toHaveBeenCalled();
  });

  it('cancels a website booking on Book Direct', async () => {
    const fixture = await seedCloudbedsWebsiteBooking(MARLO_RATE_CODE_CONFIG);
    bookedOn(fixture.externalId, 'Book Direct');

    await guestCancel(fixture);

    expect(
      pmsReservationService.cancelExternalDirectReservation,
    ).toHaveBeenCalledTimes(1);
  });

  it("refuses rather than cancels when Cloudbeds can't say which rate it is on", async () => {
    const fixture = await seedCloudbedsWebsiteBooking(MARLO_RATE_CODE_CONFIG);
    pmsReservationService.getBookedRates.mockRejectedValue(
      new Error('getReservationsWithRateDetails timed out after 4000ms'),
    );

    await expect(guestCancel(fixture)).rejects.toThrow(
      "This booking's rate couldn't be confirmed, so it can't be cancelled here; the manager handles changes.",
    );
    expect(
      pmsReservationService.cancelExternalDirectReservation,
    ).not.toHaveBeenCalled();
  });

  it('a hotel without full_deposit cancels as before, without asking Cloudbeds for the rate', async () => {
    const fixture = await seedCloudbedsWebsiteBooking({
      public_rate_plans: true,
    });

    await guestCancel(fixture);

    expect(pmsReservationService.getBookedRates).not.toHaveBeenCalled();
    expect(
      pmsReservationService.cancelExternalDirectReservation,
    ).toHaveBeenCalledTimes(1);
  });

  it('the hotel side (system) still cancels a non-refundable website booking', async () => {
    const fixture = await seedCloudbedsWebsiteBooking(MARLO_RATE_CODE_CONFIG);
    bookedOn(
      fixture.externalId,
      'Cyber November Deal: Save 40% at the Marlo Solvang (Non-Refundable)',
    );

    await service.cancelReservation(
      fixture.externalId,
      CancellationSource.SYSTEM,
      undefined,
      undefined,
      fixture.hotelId,
    );

    expect(pmsReservationService.getBookedRates).not.toHaveBeenCalled();
    expect(
      pmsReservationService.cancelExternalDirectReservation,
    ).toHaveBeenCalledTimes(1);
  });
});
