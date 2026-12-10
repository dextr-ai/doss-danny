/**
 * End to end for the Cloudbeds SDK card route: Dextr creates no payment, books
 * each room in Cloudbeds and attaches the guest's card to it, and every way
 * the submission can be too late or wrong is refused before Cloudbeds is
 * called.
 */
jest.mock('@/cloudbeds/services/CloudbedsSdkPaymentProviderService', () => ({
  __esModule: true,
  default: {
    processCardPayment: jest.fn(),
    chargeReservationBalance: jest.fn(),
  },
}));

import { CloudbedsAPIError } from '@/cloudbeds/errors';
import cloudbedsSdkPaymentProviderService from '@/cloudbeds/services/CloudbedsSdkPaymentProviderService';
import { CloudbedsReservationService } from '@/cloudbeds/services/reservationService';
import { ReservationPaymentStatus } from '@/dtos/enum/ReservationPaymentStatus';
import { ReservationStatus } from '@/dtos/enum/ReservationStatus';
import { SessionType } from '@/dtos/enum/SessionType';
import { AddressType } from '@/models/Address';
import { installPgMemTestContext } from '@/test/db/createPgMemTestContext';
import { RESERVATION_FLOW_FIXTURE_IDS } from '@/test/fixtures/reservationFlowFixture';
import { createTestRoomReservationService } from '@/test/stubs/createTestRoomReservationService';
import { StubPmsReservationService } from '@/test/stubs/StubPmsReservationService';
import { PaymentProvider, PmsProvider } from '@/types/enums';
import { randomUUID } from 'crypto';
import dayjs from 'dayjs';
import { RoomReservationService } from '../roomReservationService';

const processCardPayment =
  cloudbedsSdkPaymentProviderService.processCardPayment as jest.Mock;
const chargeReservationBalance =
  cloudbedsSdkPaymentProviderService.chargeReservationBalance as jest.Mock;

describe('Cloudbeds SDK card submission flow', () => {
  const ctx = installPgMemTestContext();
  RoomReservationService.cloudbedsStoredCardSettleMs = 0;
  const { hotelId } = RESERVATION_FLOW_FIXTURE_IDS;

  let service: RoomReservationService;
  let pmsStub: StubPmsReservationService;
  let sendTelegram: jest.Mock;
  let alertSameDayBooking: jest.Mock;

  beforeEach(async () => {
    await ctx.knex('hotels').where({ id: hotelId }).update({
      payment_provider: PaymentProvider.CLOUDBEDS_SDK,
      pms_provider: PmsProvider.CLOUDBEDS,
      telegram_alerts_group_id: '-100123',
      updated_at: new Date(),
    });

    processCardPayment.mockReset().mockResolvedValue({
      cardId: 'card-1',
      storedPaymentMethodId: 'stored-pm-1',
      redirectUrl: null,
    });
    chargeReservationBalance.mockReset().mockResolvedValue({
      status: 'successful',
      amount: 361.49,
      paymentId: 'cb-payment-1',
      redirectUrl: null,
    });
    pmsStub = new StubPmsReservationService();
    sendTelegram = jest.fn().mockResolvedValue(1);
    alertSameDayBooking = jest
      .fn()
      .mockResolvedValue({ success: true, alerted: true, call_id: 'call-1' });
    ({ service } = createTestRoomReservationService({
      knex: ctx.knex,
      externalStubs: {
        managerPhoneAlert: { alertSameDayBooking },
        pmsReservationService: pmsStub,
        smsService: {
          sendMessage: jest.fn().mockResolvedValue('sms_test_sid'),
        } as never,
        telegramNotificationService: { sendMessage: sendTelegram } as never,
      },
    }));
  });

  async function createReservation() {
    const created = await service.createSingleRoomReservation(
      {
        check_in: dayjs().add(7, 'day').format('YYYY-MM-DD'),
        check_out: dayjs().add(9, 'day').format('YYYY-MM-DD'),
        customer_email: 'ada@example.com',
        customer_first_name: 'Ada',
        customer_last_name: 'Lovelace',
        customer_phone_number: '+15559876543',
        num_adults: 2,
        room_id: 101,
        session_type: SessionType.SMS,
      } as never,
      '+15559876543',
      RESERVATION_FLOW_FIXTURE_IDS.assistantPhoneNumber,
      '77777777-7777-7777-7777-777777777777',
      SessionType.SMS,
    );

    const reservationRow = await ctx
      .knex('reservations')
      .where({ booking_id: created.booking_id })
      .first();
    await ctx.knex('address').insert({
      address_first_line: '1 Ada Way',
      address_type: AddressType.CONTACT,
      city: 'Schmoton',
      country: 'US',
      created_at: new Date(),
      customer_id: reservationRow.customer_id,
      id: randomUUID(),
      postal_code: '12345',
      state_or_province: 'OH',
      updated_at: new Date(),
    });

    const review = await ctx
      .knex('booking_reviews')
      .where({ booking_id: created.booking_id })
      .first();

    return { created, reviewId: review.reservation_review_id };
  }

  async function addRoom(bookingId: string, suffix: string) {
    const firstRoom = await ctx
      .knex('reservations')
      .where({ booking_id: bookingId })
      .first();
    const roomId = randomUUID();
    await ctx.knex('reservations').insert({
      ...firstRoom,
      booking_id: `${bookingId}${suffix}`,
      id: roomId,
    });
    const quote = await ctx
      .knex('quotes')
      .where({ reservation_id: firstRoom.id })
      .first();
    await ctx
      .knex('quotes')
      .insert({ ...quote, id: randomUUID(), reservation_id: roomId });
  }

  async function reservationsFor(bookingId: string) {
    return ctx
      .knex('reservations')
      .where('booking_id', 'like', `${bookingId}%`)
      .orderBy('booking_id');
  }

  function cardFor(reviewId: string) {
    return { reservation_review_id: reviewId, paymentMethodId: 'cbpm_test' };
  }

  async function chargeAtBooking() {
    await ctx
      .knex('hotel_configurations')
      .where({ hotel_id: hotelId })
      .update({ payment_configuration: { charge_at_booking: true } });
  }

  it('creates the booking with no Dextr payment', async () => {
    const { created } = await createReservation();

    expect(created.payment_status).toBe(
      ReservationPaymentStatus.EXTERNALLY_MANAGED,
    );
    expect(await ctx.knex('payments').count({ n: '*' })).toEqual([{ n: 0 }]);
  });

  it('books the room, attaches the card and confirms the booking', async () => {
    const { created, reviewId } = await createReservation();

    const result = await service.processCloudbedsPaymentAndCreateReservations(
      cardFor(reviewId),
    );

    expect(result).toEqual({
      success: true,
      cloudbeds_reservation_ids: ['EXT-TEST-1'],
    });
    expect(processCardPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        cloudbedsReservationId: 'EXT-TEST-1',
        paymentMethodId: 'cbpm_test',
        returnUrl: expect.stringContaining('/booking/success'),
      }),
    );
    const [room] = await reservationsFor(created.booking_id);
    expect(room.status).toBe(ReservationStatus.ACTIVE);
    expect(await ctx.knex('payments').count({ n: '*' })).toEqual([{ n: 0 }]);
  });

  it('attaches the stored card from the first room to the other rooms', async () => {
    const { created, reviewId } = await createReservation();
    await addRoom(created.booking_id, '_2');
    pmsStub.createReservation
      .mockResolvedValueOnce({ reservation_id: 'CB-1' })
      .mockResolvedValueOnce({ reservation_id: 'CB-2' });

    const result = await service.processCloudbedsPaymentAndCreateReservations(
      cardFor(reviewId),
    );

    expect(result.cloudbeds_reservation_ids).toEqual(['CB-1', 'CB-2']);
    expect(
      processCardPayment.mock.calls.map(([p]) => [
        p.cloudbedsReservationId,
        p.paymentMethodId,
      ]),
    ).toEqual([
      ['CB-1', 'cbpm_test'],
      ['CB-2', 'stored-pm-1'],
    ]);
  });

  it('cancels the first room and lets the guest retry when the card is refused', async () => {
    const { created, reviewId } = await createReservation();
    processCardPayment.mockRejectedValueOnce(new Error('card refused'));

    await expect(
      service.processCloudbedsPaymentAndCreateReservations(cardFor(reviewId)),
    ).rejects.toThrow('card refused');

    expect(pmsStub.cancelReservation).toHaveBeenCalledWith(
      expect.objectContaining({ external_id: 'EXT-TEST-1' }),
    );
    const [room] = await reservationsFor(created.booking_id);
    expect(room.status).toBe(ReservationStatus.INACTIVE);

    const retry = await service.processCloudbedsPaymentAndCreateReservations(
      cardFor(reviewId),
    );
    expect(retry.success).toBe(true);
  });

  describe('same-day booking phone alert', () => {
    it('hands the confirmed booking to the alert when the confirmation is posted', async () => {
      const { created, reviewId } = await createReservation();

      await service.processCloudbedsPaymentAndCreateReservations(
        cardFor(reviewId),
      );

      expect(sendTelegram).toHaveBeenCalled();
      expect(alertSameDayBooking).toHaveBeenCalledTimes(1);
      expect(alertSameDayBooking).toHaveBeenCalledWith(
        expect.objectContaining({ id: hotelId }),
        expect.objectContaining({ hotel_id: hotelId }),
        [
          expect.objectContaining({
            booking_id: created.booking_id,
            room_type: created.room_type,
            customer: expect.objectContaining({
              first_name: 'Ada',
              last_name: 'Lovelace',
            }),
          }),
        ],
      );
    });

    it('phones no one when the card is refused and nothing is booked', async () => {
      const { reviewId } = await createReservation();
      processCardPayment.mockRejectedValueOnce(new Error('card refused'));

      await expect(
        service.processCloudbedsPaymentAndCreateReservations(cardFor(reviewId)),
      ).rejects.toThrow('card refused');

      expect(alertSameDayBooking).not.toHaveBeenCalled();
    });

    it("loads the hotel's configuration when the caller has none at hand", async () => {
      const hotel = await ctx.knex('hotels').where({ id: hotelId }).first();
      const rooms = [
        { booking_id: 'BK1', check_in: '2026-11-05', room_type: 'Queen' },
      ];
      const alerted = new Promise<unknown[]>((resolve) => {
        alertSameDayBooking.mockImplementationOnce(async (...args) => {
          resolve(args);
          return { success: true, alerted: true };
        });
      });

      service.phoneManagerIfSameDayBooking(hotel, rooms);

      await expect(alerted).resolves.toEqual([
        hotel,
        expect.objectContaining({ hotel_id: hotelId }),
        rooms,
      ]);
    });

    it('still confirms the booking when the alert fails', async () => {
      const { created, reviewId } = await createReservation();
      alertSameDayBooking.mockRejectedValueOnce(new Error('VAPI is down'));

      const result = await service.processCloudbedsPaymentAndCreateReservations(
        cardFor(reviewId),
      );

      expect(result.success).toBe(true);
      const [room] = await reservationsFor(created.booking_id);
      expect(room.status).toBe(ReservationStatus.ACTIVE);
    });
  });

  it('returns the 3DS redirect when Cloudbeds asks for one', async () => {
    const { reviewId } = await createReservation();
    processCardPayment.mockResolvedValueOnce({
      cardId: 'card-1',
      storedPaymentMethodId: null,
      redirectUrl: 'https://3ds.example/challenge',
    });

    const result = await service.processCloudbedsPaymentAndCreateReservations(
      cardFor(reviewId),
    );

    expect(result.redirect_url).toBe('https://3ds.example/challenge');
  });

  it('still accepts a booking created as NOT_APPLICABLE before EXTERNALLY_MANAGED', async () => {
    const { created, reviewId } = await createReservation();
    await ctx
      .knex('reservations')
      .where({ booking_id: created.booking_id })
      .update({ payment_status: ReservationPaymentStatus.NOT_APPLICABLE });

    const result = await service.processCloudbedsPaymentAndCreateReservations(
      cardFor(reviewId),
    );

    expect(result.cloudbeds_reservation_ids).toEqual(['EXT-TEST-1']);
  });

  it('refuses a booking that has a Dextr payment', async () => {
    const { created, reviewId } = await createReservation();
    await ctx
      .knex('reservations')
      .where({ booking_id: created.booking_id })
      .update({ payment_status: ReservationPaymentStatus.PENDING });

    await expect(
      service.processCloudbedsPaymentAndCreateReservations(cardFor(reviewId)),
    ).rejects.toThrow('This booking link has expired');
    expect(pmsStub.createReservation).not.toHaveBeenCalled();
  });

  it('refuses a booking that is already confirmed', async () => {
    const { reviewId } = await createReservation();
    await service.processCloudbedsPaymentAndCreateReservations(
      cardFor(reviewId),
    );

    await expect(
      service.processCloudbedsPaymentAndCreateReservations(cardFor(reviewId)),
    ).rejects.toThrow('already confirmed');
  });

  it('refuses a second submission while the first is still booking', async () => {
    const { created, reviewId } = await createReservation();
    await ctx
      .knex('reservations')
      .where({ booking_id: created.booking_id })
      .update({ pms_booking_claimed_at: new Date() });

    await expect(
      service.processCloudbedsPaymentAndCreateReservations(cardFor(reviewId)),
    ).rejects.toThrow('already being confirmed');
    expect(pmsStub.createReservation).not.toHaveBeenCalled();
  });

  it('stops booking when another submission takes over the claim', async () => {
    const { created, reviewId } = await createReservation();
    await addRoom(created.booking_id, '_2');
    pmsStub.createReservation.mockImplementationOnce(async () => {
      // A second submission takes over room 2 after this claim went stale.
      await ctx
        .knex('reservations')
        .where({ booking_id: `${created.booking_id}_2` })
        .update({ pms_booking_claimed_at: new Date(Date.now() + 1000) });
      return { reservation_id: 'CB-1' };
    });

    const result = await service.processCloudbedsPaymentAndCreateReservations(
      cardFor(reviewId),
    );

    expect(result.cloudbeds_reservation_ids).toEqual(['CB-1']);
    expect(pmsStub.createReservation).toHaveBeenCalledTimes(1);
  });

  describe('charging at booking (payment_configuration.charge_at_booking)', () => {
    it('leaves the charge to the hotel when the setting is off', async () => {
      const { reviewId } = await createReservation();

      await service.processCloudbedsPaymentAndCreateReservations(
        cardFor(reviewId),
      );

      expect(chargeReservationBalance).not.toHaveBeenCalled();
    });

    it('charges a single room once with the payment token, without storing the card first', async () => {
      await chargeAtBooking();
      const { created, reviewId } = await createReservation();

      const result = await service.processCloudbedsPaymentAndCreateReservations(
        cardFor(reviewId),
      );

      expect(result).toEqual({
        success: true,
        cloudbeds_reservation_ids: ['EXT-TEST-1'],
      });
      expect(processCardPayment).not.toHaveBeenCalled();
      expect(chargeReservationBalance).toHaveBeenCalledTimes(1);
      expect(chargeReservationBalance).toHaveBeenCalledWith({
        hotelId,
        cloudbedsReservationId: 'EXT-TEST-1',
        paymentMethodId: 'cbpm_test',
        description: `Booking ${created.booking_id.toUpperCase()}`,
        returnUrl: expect.stringContaining('/booking/success'),
        // Full payment: the quote's 100, plus rounding room for Cloudbeds' total.
        maxAmount: expect.closeTo(100.05, 5),
      });
      const [room] = await reservationsFor(created.booking_id);
      expect(room.status).toBe(ReservationStatus.ACTIVE);
      await new Promise((resolve) => setImmediate(resolve));
      expect(JSON.stringify(sendTelegram.mock.calls)).toContain(
        'Paid in full at booking through Cloudbeds Payments.',
      );
    });

    it('tells the hotel what was charged when it matches the quote', async () => {
      await chargeAtBooking();
      chargeReservationBalance.mockResolvedValueOnce({
        status: 'successful',
        amount: 100,
        paymentId: 'cb-payment-1',
        redirectUrl: null,
      });
      const { reviewId } = await createReservation();

      await service.processCloudbedsPaymentAndCreateReservations(
        cardFor(reviewId),
      );

      await new Promise((resolve) => setImmediate(resolve));
      const telegram = JSON.stringify(sendTelegram.mock.calls);
      expect(telegram).toContain('Charged Now: $100.00');
      expect(telegram).not.toContain('was charged');
    });

    it('warns the hotel when Cloudbeds charged less than the guest was shown', async () => {
      await chargeAtBooking();
      // The Cloudbeds reservation total is lower than the quote (a tax that
      // isn't switched on for the booking source), so the balance caps it.
      chargeReservationBalance.mockResolvedValueOnce({
        status: 'successful',
        amount: 87,
        paymentId: 'cb-payment-1',
        redirectUrl: null,
      });
      const { reviewId } = await createReservation();

      await service.processCloudbedsPaymentAndCreateReservations(
        cardFor(reviewId),
      );

      await new Promise((resolve) => setImmediate(resolve));
      const telegram = JSON.stringify(sendTelegram.mock.calls);
      expect(telegram).toContain('Charged Now: $87.00');
      expect(telegram).toContain(
        'The guest was shown $100.00 due now, but $87.00 was charged.',
      );
    });

    it('charges nothing now when the deposit policy asks for nothing at booking', async () => {
      await chargeAtBooking();
      pmsStub.getQuote.mockResolvedValue({
        amountCharged: 0,
        base_rate: 80,
        fees: 10,
        taxes: 10,
        total_amount: 100,
      });
      const { created, reviewId } = await createReservation();

      const result = await service.processCloudbedsPaymentAndCreateReservations(
        cardFor(reviewId),
      );

      expect(result.success).toBe(true);
      expect(chargeReservationBalance).not.toHaveBeenCalled();
      expect(processCardPayment).toHaveBeenCalledTimes(1);
      const [room] = await reservationsFor(created.booking_id);
      expect(room.status).toBe(ReservationStatus.ACTIVE);
    });

    it('charges only the deposit the review page showed, and says so', async () => {
      await chargeAtBooking();
      pmsStub.getQuote.mockResolvedValue({
        amountCharged: 30,
        base_rate: 80,
        fees: 10,
        taxes: 10,
        total_amount: 100,
      });
      const { reviewId } = await createReservation();

      await service.processCloudbedsPaymentAndCreateReservations(
        cardFor(reviewId),
      );

      expect(chargeReservationBalance).toHaveBeenCalledWith(
        expect.objectContaining({ maxAmount: 30 }),
      );
      await new Promise((resolve) => setImmediate(resolve));
      const telegram = JSON.stringify(sendTelegram.mock.calls);
      expect(telegram).toContain(
        'Deposit charged at booking through Cloudbeds Payments.',
      );
      expect(telegram).not.toContain('Paid in full at booking');
    });

    it('charges every room of a multi-room booking', async () => {
      await chargeAtBooking();
      const { created, reviewId } = await createReservation();
      await addRoom(created.booking_id, '_2');
      pmsStub.createReservation
        .mockResolvedValueOnce({ reservation_id: 'CB-1' })
        .mockResolvedValueOnce({ reservation_id: 'CB-2' });

      await service.processCloudbedsPaymentAndCreateReservations(
        cardFor(reviewId),
      );

      // Every room is charged to the card stored on room 1.
      expect(
        chargeReservationBalance.mock.calls.map(([p]) => [
          p.cloudbedsReservationId,
          p.cardToken,
        ]),
      ).toEqual([
        ['CB-1', 'card-1'],
        ['CB-2', 'card-1'],
      ]);
    });

    it('cancels the booking and lets the guest retry when the charge is declined', async () => {
      await chargeAtBooking();
      const { created, reviewId } = await createReservation();
      const declined = {
        status: 'failed',
        amount: 361.49,
        paymentId: null,
        redirectUrl: null,
      };
      chargeReservationBalance.mockResolvedValueOnce(declined);

      await expect(
        service.processCloudbedsPaymentAndCreateReservations(cardFor(reviewId)),
      ).rejects.toThrow('Your card could not be charged');

      // The payment token is spent once and never retried.
      expect(chargeReservationBalance).toHaveBeenCalledTimes(1);
      expect(pmsStub.cancelReservation).toHaveBeenCalledWith(
        expect.objectContaining({ external_id: 'EXT-TEST-1' }),
      );
      const [room] = await reservationsFor(created.booking_id);
      expect(room.status).toBe(ReservationStatus.INACTIVE);

      const retry = await service.processCloudbedsPaymentAndCreateReservations(
        cardFor(reviewId),
      );
      expect(retry.success).toBe(true);
    });

    it('keeps the booking when a later room is declined after the first was charged', async () => {
      await chargeAtBooking();
      const { created, reviewId } = await createReservation();
      await addRoom(created.booking_id, '_2');
      pmsStub.createReservation
        .mockResolvedValueOnce({ reservation_id: 'CB-1' })
        .mockResolvedValueOnce({ reservation_id: 'CB-2' });
      chargeReservationBalance
        .mockResolvedValueOnce({
          status: 'successful',
          amount: 100,
          paymentId: 'p-1',
          redirectUrl: null,
        })
        .mockResolvedValueOnce({
          status: 'failed',
          amount: 100,
          paymentId: null,
          redirectUrl: null,
        })
        .mockResolvedValueOnce({
          status: 'failed',
          amount: 100,
          paymentId: null,
          redirectUrl: null,
        });

      const result = await service.processCloudbedsPaymentAndCreateReservations(
        cardFor(reviewId),
      );

      expect(result.cloudbeds_reservation_ids).toEqual(['CB-1', 'CB-2']);
      expect(pmsStub.cancelReservation).not.toHaveBeenCalled();
      await new Promise((resolve) => setImmediate(resolve));
      expect(JSON.stringify(sendTelegram.mock.calls)).toContain(
        'Check the payment in Cloudbeds',
      );
    });

    it('keeps the booking and flags the payment when the charge outcome is unknown', async () => {
      await chargeAtBooking();
      const { created, reviewId } = await createReservation();
      chargeReservationBalance.mockRejectedValueOnce(
        new CloudbedsAPIError(
          'Network error connecting to Cloudbeds postCharge',
          500,
        ),
      );

      const result = await service.processCloudbedsPaymentAndCreateReservations(
        cardFor(reviewId),
      );

      expect(result.success).toBe(true);
      expect(chargeReservationBalance).toHaveBeenCalledTimes(1);
      expect(pmsStub.cancelReservation).not.toHaveBeenCalled();
      const [room] = await reservationsFor(created.booking_id);
      expect(room.status).toBe(ReservationStatus.ACTIVE);
      await new Promise((resolve) => setImmediate(resolve));
      expect(JSON.stringify(sendTelegram.mock.calls)).toContain(
        'Check the payment in Cloudbeds',
      );
    });

    it('keeps the booking when room 1 has an unknown outcome and room 2 is refused', async () => {
      await chargeAtBooking();
      const { created, reviewId } = await createReservation();
      await addRoom(created.booking_id, '_2');
      pmsStub.createReservation
        .mockResolvedValueOnce({ reservation_id: 'CB-1' })
        .mockResolvedValueOnce({ reservation_id: 'CB-2' });
      chargeReservationBalance
        .mockRejectedValueOnce(
          new CloudbedsAPIError('Cloudbeds postCharge failed: timeout', 504),
        )
        .mockResolvedValueOnce({
          status: 'failed',
          amount: 100,
          paymentId: null,
          redirectUrl: null,
        });

      const result = await service.processCloudbedsPaymentAndCreateReservations(
        cardFor(reviewId),
      );

      expect(result.cloudbeds_reservation_ids).toEqual(['CB-1', 'CB-2']);
      expect(pmsStub.cancelReservation).not.toHaveBeenCalled();
      await new Promise((resolve) => setImmediate(resolve));
      expect(JSON.stringify(sendTelegram.mock.calls)).toContain(
        'Check the payment in Cloudbeds',
      );
    });

    it("tries the stored card's paymentMethodId as the card token after Cloudbeds refuses the cardID", async () => {
      await chargeAtBooking();
      const { created, reviewId } = await createReservation();
      await addRoom(created.booking_id, '_2');
      pmsStub.createReservation
        .mockResolvedValueOnce({ reservation_id: 'CB-1' })
        .mockResolvedValueOnce({ reservation_id: 'CB-2' });
      chargeReservationBalance.mockRejectedValueOnce(
        new CloudbedsAPIError('An unexpected error occurred', 200),
      );

      const result = await service.processCloudbedsPaymentAndCreateReservations(
        cardFor(reviewId),
      );

      expect(result.success).toBe(true);
      // Rooms booked as separate reservations share the card stored on room 1.
      expect(
        chargeReservationBalance.mock.calls.map(([p]) => [
          p.cloudbedsReservationId,
          p.cardToken,
        ]),
      ).toEqual([
        ['CB-1', 'card-1'],
        ['CB-1', 'stored-pm-1'],
        ['CB-2', 'card-1'],
      ]);
      expect(pmsStub.cancelReservation).not.toHaveBeenCalled();
    });

    it('spends the one-use payment token on a single postCharge and never on postCreditCard', async () => {
      await chargeAtBooking();
      const { reviewId } = await createReservation();
      chargeReservationBalance.mockRejectedValue(
        new CloudbedsAPIError('An unexpected error occurred', 200),
      );

      await expect(
        service.processCloudbedsPaymentAndCreateReservations(cardFor(reviewId)),
      ).rejects.toThrow('Your card could not be charged');

      expect(processCardPayment).not.toHaveBeenCalled();
      const sent = chargeReservationBalance.mock.calls.map(([p]) => p);
      expect(sent).toHaveLength(1);
      expect(sent[0].paymentMethodId).toBe('cbpm_test');
      expect(sent[0]).not.toHaveProperty('cardToken');
      expect(pmsStub.cancelReservation).toHaveBeenCalled();
    });

    it('never sends the payment token to postCharge once postCreditCard has used it', async () => {
      await chargeAtBooking();
      const { created, reviewId } = await createReservation();
      await addRoom(created.booking_id, '_2');
      pmsStub.createReservation
        .mockResolvedValueOnce({ reservation_id: 'CB-1' })
        .mockResolvedValueOnce({ reservation_id: 'CB-2' });
      chargeReservationBalance.mockRejectedValue(
        new CloudbedsAPIError('An unexpected error occurred', 200),
      );

      await expect(
        service.processCloudbedsPaymentAndCreateReservations(cardFor(reviewId)),
      ).rejects.toThrow('Your card could not be charged');

      const sent = chargeReservationBalance.mock.calls.map(([p]) => p);
      expect(sent).toHaveLength(2);
      expect(sent.map((p) => p.cardToken)).not.toContain('cbpm_test');
      expect(sent.every((p) => !('paymentMethodId' in p))).toBe(true);
    });

    it('charges the stored paymentMethodId as the card token when Cloudbeds returns no cardID', async () => {
      await chargeAtBooking();
      const { created, reviewId } = await createReservation();
      await addRoom(created.booking_id, '_2');
      pmsStub.createReservation
        .mockResolvedValueOnce({ reservation_id: 'CB-1' })
        .mockResolvedValueOnce({ reservation_id: 'CB-2' });
      processCardPayment.mockResolvedValueOnce({
        cardId: null,
        storedPaymentMethodId: 'stored-pm-1',
        redirectUrl: null,
      });

      await service.processCloudbedsPaymentAndCreateReservations(
        cardFor(reviewId),
      );

      expect(
        chargeReservationBalance.mock.calls.map(([p]) => p.cardToken),
      ).toEqual(['stored-pm-1', 'stored-pm-1']);
    });

    it('keeps the booking and flags it when Cloudbeds returns no id for the stored card', async () => {
      await chargeAtBooking();
      const { created, reviewId } = await createReservation();
      await addRoom(created.booking_id, '_2');
      pmsStub.createReservation
        .mockResolvedValueOnce({ reservation_id: 'CB-1' })
        .mockResolvedValueOnce({ reservation_id: 'CB-2' });
      processCardPayment.mockResolvedValueOnce({
        cardId: null,
        storedPaymentMethodId: null,
        redirectUrl: null,
      });

      const result = await service.processCloudbedsPaymentAndCreateReservations(
        cardFor(reviewId),
      );

      expect(result.success).toBe(true);
      expect(chargeReservationBalance).not.toHaveBeenCalled();
      expect(pmsStub.cancelReservation).not.toHaveBeenCalled();
      const rooms = await reservationsFor(created.booking_id);
      expect(rooms.map((r) => r.status)).toEqual([
        ReservationStatus.ACTIVE,
        ReservationStatus.ACTIVE,
      ]);
      await new Promise((resolve) => setImmediate(resolve));
      expect(JSON.stringify(sendTelegram.mock.calls)).toContain(
        'Check the payment in Cloudbeds',
      );
    });

    it('confirms the booking without a payment flag when Cloudbeds says nothing is due', async () => {
      await chargeAtBooking();
      const { created, reviewId } = await createReservation();
      chargeReservationBalance.mockResolvedValueOnce({
        status: 'nothing_due',
        amount: 0,
        paymentId: null,
        redirectUrl: null,
      });

      const result = await service.processCloudbedsPaymentAndCreateReservations(
        cardFor(reviewId),
      );

      expect(result).toEqual({
        success: true,
        cloudbeds_reservation_ids: ['EXT-TEST-1'],
      });
      expect(chargeReservationBalance).toHaveBeenCalledTimes(1);
      // The payment token was not spent, so it stores the card instead.
      expect(processCardPayment).toHaveBeenCalledTimes(1);
      expect(processCardPayment).toHaveBeenCalledWith(
        expect.objectContaining({
          cloudbedsReservationId: 'EXT-TEST-1',
          paymentMethodId: 'cbpm_test',
        }),
      );
      expect(pmsStub.cancelReservation).not.toHaveBeenCalled();
      const [room] = await reservationsFor(created.booking_id);
      expect(room.status).toBe(ReservationStatus.ACTIVE);
      await new Promise((resolve) => setImmediate(resolve));
      const telegram = JSON.stringify(sendTelegram.mock.calls);
      expect(telegram).not.toContain('Check the payment in Cloudbeds');
      // Nothing was charged, so no charged amount and no shortfall warning.
      expect(telegram).not.toContain('Charged Now');
      expect(telegram).not.toContain('was charged');
    });

    it('cancels the booking when Cloudbeds declines the card', async () => {
      await chargeAtBooking();
      const { created, reviewId } = await createReservation();
      chargeReservationBalance.mockRejectedValue(
        new CloudbedsAPIError('Card declined', 402),
      );

      await expect(
        service.processCloudbedsPaymentAndCreateReservations(cardFor(reviewId)),
      ).rejects.toThrow('Your card could not be charged');

      expect(chargeReservationBalance).toHaveBeenCalledTimes(1);
      expect(pmsStub.cancelReservation).toHaveBeenCalled();
      const [room] = await reservationsFor(created.booking_id);
      expect(room.status).toBe(ReservationStatus.INACTIVE);
    });

    it('flags the rooms left uncharged when room 1 needs 3DS', async () => {
      await chargeAtBooking();
      const { created, reviewId } = await createReservation();
      await addRoom(created.booking_id, '_2');
      pmsStub.createReservation
        .mockResolvedValueOnce({ reservation_id: 'CB-1' })
        .mockResolvedValueOnce({ reservation_id: 'CB-2' });
      chargeReservationBalance.mockResolvedValueOnce({
        status: 'pending',
        amount: 100,
        paymentId: 'p-1',
        redirectUrl: 'https://3ds.example/charge',
      });

      const result = await service.processCloudbedsPaymentAndCreateReservations(
        cardFor(reviewId),
      );

      expect(result.redirect_url).toBe('https://3ds.example/charge');
      expect(chargeReservationBalance).toHaveBeenCalledTimes(1);
      await new Promise((resolve) => setImmediate(resolve));
      expect(JSON.stringify(sendTelegram.mock.calls)).toContain(
        'Check the payment in Cloudbeds',
      );
    });

    it('sends the guest to the bank page when the charge needs 3DS', async () => {
      await chargeAtBooking();
      const { reviewId } = await createReservation();
      chargeReservationBalance.mockResolvedValueOnce({
        status: 'pending',
        amount: 361.49,
        paymentId: 'cb-payment-1',
        redirectUrl: 'https://3ds.example/charge',
      });

      const result = await service.processCloudbedsPaymentAndCreateReservations(
        cardFor(reviewId),
      );

      expect(result.redirect_url).toBe('https://3ds.example/charge');
    });

    it('does not charge while storing the card still needs 3DS', async () => {
      await chargeAtBooking();
      const { created, reviewId } = await createReservation();
      await addRoom(created.booking_id, '_2');
      pmsStub.createReservation
        .mockResolvedValueOnce({ reservation_id: 'CB-1' })
        .mockResolvedValueOnce({ reservation_id: 'CB-2' });
      processCardPayment.mockResolvedValueOnce({
        cardId: 'card-1',
        storedPaymentMethodId: null,
        redirectUrl: 'https://3ds.example/challenge',
      });

      const result = await service.processCloudbedsPaymentAndCreateReservations(
        cardFor(reviewId),
      );

      expect(result.redirect_url).toBe('https://3ds.example/challenge');
      expect(chargeReservationBalance).not.toHaveBeenCalled();
    });
  });

  describe('the review page after the booking', () => {
    it('checks availability before the booking but not once the room is booked', async () => {
      const { reviewId } = await createReservation();
      pmsStub.validateRoomAvailability.mockClear();

      await service.getReservationDetailsByReviewId(reviewId);
      expect(pmsStub.validateRoomAvailability).toHaveBeenCalledTimes(1);

      await service.processCloudbedsPaymentAndCreateReservations(
        cardFor(reviewId),
      );
      pmsStub.validateRoomAvailability.mockClear();
      pmsStub.validateRoomAvailability.mockRejectedValue(
        new Error(
          'Room type 101 is no longer available for the requested dates',
        ),
      );

      await expect(
        service.getReservationDetailsByReviewId(reviewId),
      ).resolves.toBeDefined();
      expect(pmsStub.validateRoomAvailability).not.toHaveBeenCalled();
    });
  });

  it('refuses a hotel that is not on the Cloudbeds SDK', async () => {
    const { reviewId } = await createReservation();
    await ctx
      .knex('hotels')
      .where({ id: hotelId })
      .update({ payment_provider: PaymentProvider.STRIPE });

    await expect(
      service.processCloudbedsPaymentAndCreateReservations(cardFor(reviewId)),
    ).rejects.toThrow('does not collect cards through the Cloudbeds SDK');
    expect(pmsStub.createReservation).not.toHaveBeenCalled();
  });

  describe('processCloudbedsSubReservation', () => {
    let cloudbeds: {
      createReservationsForBooking: jest.Mock;
      cancelReservation: jest.Mock;
    };

    // Multi-room bookings need the real Cloudbeds service type; its Cloudbeds
    // calls are mocked.
    function useCloudbedsService() {
      cloudbeds = Object.assign(
        Object.create(CloudbedsReservationService.prototype),
        {
          createReservationsForBooking: jest.fn(),
          cancelReservation: jest
            .fn()
            .mockResolvedValue({ status: true, reservation_id: 'CB-1' }),
        },
      );
      ({ service } = createTestRoomReservationService({
        knex: ctx.knex,
        externalStubs: {
          managerPhoneAlert: { alertSameDayBooking },
          pmsReservationService: cloudbeds as never,
          smsService: {
            sendMessage: jest.fn().mockResolvedValue('sms_test_sid'),
          } as never,
          telegramNotificationService: { sendMessage: sendTelegram } as never,
        },
      }));
    }

    it('books every room as one Cloudbeds reservation and attaches the card once', async () => {
      const { created, reviewId } = await createReservation();
      await addRoom(created.booking_id, '_2');
      useCloudbedsService();
      cloudbeds.createReservationsForBooking.mockResolvedValue({
        reservation_id: 'CB-1',
        sub_reservations: [
          { booking_id: created.booking_id, sub_reservation_id: 'CB-1' },
          {
            booking_id: `${created.booking_id}_2`,
            sub_reservation_id: 'CB-1-2',
          },
        ],
      });

      const result = await service.processCloudbedsSubReservation(
        cardFor(reviewId),
      );

      expect(result).toEqual({
        success: true,
        cloudbeds_reservation_ids: ['CB-1'],
      });
      expect(cloudbeds.createReservationsForBooking).toHaveBeenCalledTimes(1);
      expect(processCardPayment).toHaveBeenCalledTimes(1);
      expect(processCardPayment).toHaveBeenCalledWith(
        expect.objectContaining({
          cloudbedsReservationId: 'CB-1',
          paymentMethodId: 'cbpm_test',
        }),
      );
      const rooms = await reservationsFor(created.booking_id);
      expect(rooms.map((r) => [r.external_id, r.status])).toEqual([
        ['CB-1', ReservationStatus.ACTIVE],
        ['CB-1-2', ReservationStatus.ACTIVE],
      ]);
    });

    it('hands every room to the same-day booking alert in one call', async () => {
      const { created, reviewId } = await createReservation();
      await addRoom(created.booking_id, '_2');
      useCloudbedsService();
      cloudbeds.createReservationsForBooking.mockResolvedValue({
        reservation_id: 'CB-1',
        sub_reservations: [
          { booking_id: created.booking_id, sub_reservation_id: 'CB-1' },
          {
            booking_id: `${created.booking_id}_2`,
            sub_reservation_id: 'CB-1-2',
          },
        ],
      });

      await service.processCloudbedsSubReservation(cardFor(reviewId));

      expect(alertSameDayBooking).toHaveBeenCalledTimes(1);
      const [, , rooms] = alertSameDayBooking.mock.calls[0];
      expect(rooms.map((r: { booking_id: string }) => r.booking_id)).toEqual([
        created.booking_id,
        `${created.booking_id}_2`,
      ]);
    });

    it('still accepts rooms created as NOT_APPLICABLE before EXTERNALLY_MANAGED', async () => {
      const { created, reviewId } = await createReservation();
      await addRoom(created.booking_id, '_2');
      await ctx
        .knex('reservations')
        .where('booking_id', 'like', `${created.booking_id}%`)
        .update({ payment_status: ReservationPaymentStatus.NOT_APPLICABLE });
      useCloudbedsService();
      cloudbeds.createReservationsForBooking.mockResolvedValue({
        reservation_id: 'CB-1',
        sub_reservations: [
          { booking_id: created.booking_id, sub_reservation_id: 'CB-1' },
          {
            booking_id: `${created.booking_id}_2`,
            sub_reservation_id: 'CB-1-2',
          },
        ],
      });

      const result = await service.processCloudbedsSubReservation(
        cardFor(reviewId),
      );

      expect(result.cloudbeds_reservation_ids).toEqual(['CB-1']);
    });

    it('refuses a card for an EMAIL booking the guest has not reviewed', async () => {
      const created = await service.createSingleRoomReservation(
        {
          check_in: dayjs().add(7, 'day').format('YYYY-MM-DD'),
          check_out: dayjs().add(9, 'day').format('YYYY-MM-DD'),
          num_adults: 2,
          room_id: 101,
          session_type: SessionType.EMAIL,
        } as never,
        'thread-abc',
        RESERVATION_FLOW_FIXTURE_IDS.assistantPhoneNumber,
        '77777777-7777-7777-7777-777777777777',
        SessionType.EMAIL,
      );
      await addRoom(created.booking_id, '_2');
      const review = await ctx
        .knex('booking_reviews')
        .where({ booking_id: created.booking_id })
        .first();
      useCloudbedsService();

      await expect(
        service.processCloudbedsSubReservation(
          cardFor(review.reservation_review_id),
        ),
      ).rejects.toThrow(/must complete the review page/);

      expect(cloudbeds.createReservationsForBooking).not.toHaveBeenCalled();
      expect(processCardPayment).not.toHaveBeenCalled();
      expect(await reservationsFor(created.booking_id)).toMatchObject([
        { status: ReservationStatus.INACTIVE },
        { status: ReservationStatus.INACTIVE },
      ]);
    });

    it('cancels the whole reservation and lets the guest retry when the card is refused', async () => {
      const { created, reviewId } = await createReservation();
      await addRoom(created.booking_id, '_2');
      useCloudbedsService();
      cloudbeds.createReservationsForBooking.mockResolvedValue({
        reservation_id: 'CB-1',
        sub_reservations: [
          { booking_id: created.booking_id, sub_reservation_id: 'CB-1' },
          {
            booking_id: `${created.booking_id}_2`,
            sub_reservation_id: 'CB-1-2',
          },
        ],
      });
      processCardPayment.mockRejectedValueOnce(new Error('card refused'));

      await expect(
        service.processCloudbedsSubReservation(cardFor(reviewId)),
      ).rejects.toThrow('card refused');

      expect(cloudbeds.cancelReservation).toHaveBeenCalledTimes(1);
      expect(cloudbeds.cancelReservation).toHaveBeenCalledWith(
        expect.objectContaining({ external_id: 'CB-1' }),
      );
      const rooms = await reservationsFor(created.booking_id);
      expect(rooms.map((r) => r.status)).toEqual([
        ReservationStatus.INACTIVE,
        ReservationStatus.INACTIVE,
      ]);
    });

    it('cancels the Cloudbeds reservation when a room cannot be saved', async () => {
      const { created, reviewId } = await createReservation();
      await addRoom(created.booking_id, '_2');
      useCloudbedsService();
      cloudbeds.createReservationsForBooking.mockResolvedValue({
        reservation_id: 'CB-1',
        sub_reservations: [
          { booking_id: created.booking_id, sub_reservation_id: 'CB-1' },
        ],
      });

      await expect(
        service.processCloudbedsSubReservation(cardFor(reviewId)),
      ).rejects.toThrow('Failed to create one or more PMS reservations');

      expect(cloudbeds.cancelReservation).toHaveBeenCalledWith(
        expect.objectContaining({ external_id: 'CB-1' }),
      );
      expect(processCardPayment).not.toHaveBeenCalled();
    });

    describe('charging at booking (payment_configuration.charge_at_booking)', () => {
      async function bookTwoRooms() {
        const { created, reviewId } = await createReservation();
        await addRoom(created.booking_id, '_2');
        useCloudbedsService();
        cloudbeds.createReservationsForBooking.mockResolvedValue({
          reservation_id: 'CB-1',
          sub_reservations: [
            { booking_id: created.booking_id, sub_reservation_id: 'CB-1' },
            {
              booking_id: `${created.booking_id}_2`,
              sub_reservation_id: 'CB-1-2',
            },
          ],
        });
        return { created, reviewId };
      }

      it('leaves the charge to the hotel when the setting is off', async () => {
        const { reviewId } = await bookTwoRooms();

        await service.processCloudbedsSubReservation(cardFor(reviewId));

        expect(chargeReservationBalance).not.toHaveBeenCalled();
      });

      it('charges every room once, on the main reservation, with the payment token', async () => {
        await chargeAtBooking();
        const { created, reviewId } = await bookTwoRooms();

        const result = await service.processCloudbedsSubReservation(
          cardFor(reviewId),
        );

        expect(result).toEqual({
          success: true,
          cloudbeds_reservation_ids: ['CB-1'],
        });
        expect(processCardPayment).not.toHaveBeenCalled();
        expect(chargeReservationBalance).toHaveBeenCalledTimes(1);
        expect(chargeReservationBalance).toHaveBeenCalledWith({
          hotelId,
          cloudbedsReservationId: 'CB-1',
          paymentMethodId: 'cbpm_test',
          description: `Booking ${created.booking_id.toUpperCase()}`,
          returnUrl: expect.stringContaining('/booking/success'),
          // Full payment for both rooms (100 each), plus rounding room.
          maxAmount: expect.closeTo(200.05, 5),
        });
        const rooms = await reservationsFor(created.booking_id);
        expect(rooms.map((r) => r.status)).toEqual([
          ReservationStatus.ACTIVE,
          ReservationStatus.ACTIVE,
        ]);
        await new Promise((resolve) => setImmediate(resolve));
        expect(JSON.stringify(sendTelegram.mock.calls)).toContain(
          'Paid in full at booking through Cloudbeds Payments.',
        );
      });

      it('warns the hotel when Cloudbeds charged less than the guest was shown', async () => {
        await chargeAtBooking();
        chargeReservationBalance.mockResolvedValueOnce({
          status: 'successful',
          amount: 174,
          paymentId: 'cb-payment-1',
          redirectUrl: null,
        });
        const { reviewId } = await bookTwoRooms();

        await service.processCloudbedsSubReservation(cardFor(reviewId));

        await new Promise((resolve) => setImmediate(resolve));
        const telegram = JSON.stringify(sendTelegram.mock.calls);
        expect(telegram).toContain('Charged Now: $174.00');
        expect(telegram).toContain(
          'The guest was shown $200.00 due now, but $174.00 was charged.',
        );
      });

      it('charges nothing now when the deposit policy asks for nothing at booking', async () => {
        await chargeAtBooking();
        pmsStub.getQuote.mockResolvedValue({
          amountCharged: 0,
          base_rate: 80,
          fees: 10,
          taxes: 10,
          total_amount: 100,
        });
        const { reviewId } = await bookTwoRooms();

        const result = await service.processCloudbedsSubReservation(
          cardFor(reviewId),
        );

        expect(result.success).toBe(true);
        expect(chargeReservationBalance).not.toHaveBeenCalled();
        expect(processCardPayment).toHaveBeenCalledTimes(1);
      });

      it('charges only the deposits the review page showed, and says so', async () => {
        await chargeAtBooking();
        pmsStub.getQuote.mockResolvedValue({
          amountCharged: 30,
          base_rate: 80,
          fees: 10,
          taxes: 10,
          total_amount: 100,
        });
        const { reviewId } = await bookTwoRooms();

        await service.processCloudbedsSubReservation(cardFor(reviewId));

        expect(chargeReservationBalance).toHaveBeenCalledWith(
          expect.objectContaining({ maxAmount: 60 }),
        );
        await new Promise((resolve) => setImmediate(resolve));
        const telegram = JSON.stringify(sendTelegram.mock.calls);
        expect(telegram).toContain(
          'Deposit charged at booking through Cloudbeds Payments.',
        );
        expect(telegram).not.toContain('Paid in full at booking');
      });

      it('cancels the whole reservation and lets the guest retry when Cloudbeds refuses the charge', async () => {
        await chargeAtBooking();
        const { created, reviewId } = await bookTwoRooms();
        chargeReservationBalance.mockRejectedValue(
          new CloudbedsAPIError('Card declined', 402),
        );

        await expect(
          service.processCloudbedsSubReservation(cardFor(reviewId)),
        ).rejects.toThrow('Your card could not be charged');

        // One postCharge with the payment token; the card was never stored.
        expect(processCardPayment).not.toHaveBeenCalled();
        expect(
          chargeReservationBalance.mock.calls.map(([p]) => p.paymentMethodId),
        ).toEqual(['cbpm_test']);
        expect(cloudbeds.cancelReservation).toHaveBeenCalledTimes(1);
        expect(cloudbeds.cancelReservation).toHaveBeenCalledWith(
          expect.objectContaining({ external_id: 'CB-1' }),
        );
        const rooms = await reservationsFor(created.booking_id);
        expect(rooms.map((r) => r.status)).toEqual([
          ReservationStatus.INACTIVE,
          ReservationStatus.INACTIVE,
        ]);
      });

      it('keeps the booking and flags the payment when the charge outcome is unknown', async () => {
        await chargeAtBooking();
        const { created, reviewId } = await bookTwoRooms();
        chargeReservationBalance.mockRejectedValueOnce(
          new CloudbedsAPIError(
            'Network error connecting to Cloudbeds postCharge',
            500,
          ),
        );

        const result = await service.processCloudbedsSubReservation(
          cardFor(reviewId),
        );

        expect(result.success).toBe(true);
        expect(chargeReservationBalance).toHaveBeenCalledTimes(1);
        expect(cloudbeds.cancelReservation).not.toHaveBeenCalled();
        const rooms = await reservationsFor(created.booking_id);
        expect(rooms.map((r) => r.status)).toEqual([
          ReservationStatus.ACTIVE,
          ReservationStatus.ACTIVE,
        ]);
        await new Promise((resolve) => setImmediate(resolve));
        expect(JSON.stringify(sendTelegram.mock.calls)).toContain(
          'Check the payment in Cloudbeds',
        );
      });

      it('sends the guest to the bank page when the charge needs 3DS', async () => {
        await chargeAtBooking();
        const { reviewId } = await bookTwoRooms();
        chargeReservationBalance.mockResolvedValueOnce({
          status: 'pending',
          amount: 200,
          paymentId: 'cb-payment-1',
          redirectUrl: 'https://3ds.example/charge',
        });

        const result = await service.processCloudbedsSubReservation(
          cardFor(reviewId),
        );

        expect(result.redirect_url).toBe('https://3ds.example/charge');
      });

      it('stores the card with the unused payment token when Cloudbeds says nothing is due', async () => {
        await chargeAtBooking();
        const { created, reviewId } = await bookTwoRooms();
        chargeReservationBalance.mockResolvedValueOnce({
          status: 'nothing_due',
          amount: 0,
          paymentId: null,
          redirectUrl: null,
        });

        const result = await service.processCloudbedsSubReservation(
          cardFor(reviewId),
        );

        expect(result.success).toBe(true);
        expect(processCardPayment).toHaveBeenCalledTimes(1);
        expect(processCardPayment).toHaveBeenCalledWith(
          expect.objectContaining({
            cloudbedsReservationId: 'CB-1',
            paymentMethodId: 'cbpm_test',
          }),
        );
        expect(cloudbeds.cancelReservation).not.toHaveBeenCalled();
        const rooms = await reservationsFor(created.booking_id);
        expect(rooms.map((r) => r.status)).toEqual([
          ReservationStatus.ACTIVE,
          ReservationStatus.ACTIVE,
        ]);
        await new Promise((resolve) => setImmediate(resolve));
        const telegram = JSON.stringify(sendTelegram.mock.calls);
        expect(telegram).not.toContain('Charged Now');
        expect(telegram).not.toContain('was charged');
      });

      it('keeps the booking and flags the payment when Cloudbeds charges less than the full payment', async () => {
        await chargeAtBooking();
        const { reviewId } = await bookTwoRooms();
        chargeReservationBalance.mockResolvedValueOnce({
          status: 'pending',
          amount: 200,
          paymentId: 'cb-payment-1',
          redirectUrl: null,
        });

        const result = await service.processCloudbedsSubReservation(
          cardFor(reviewId),
        );

        expect(result.success).toBe(true);
        expect(cloudbeds.cancelReservation).not.toHaveBeenCalled();
        await new Promise((resolve) => setImmediate(resolve));
        expect(JSON.stringify(sendTelegram.mock.calls)).toContain(
          'Check the payment in Cloudbeds',
        );
      });
    });

    it('sends a single room through the per-room flow unchanged', async () => {
      const { created, reviewId } = await createReservation();

      const result = await service.processCloudbedsSubReservation(
        cardFor(reviewId),
      );

      expect(result).toEqual({
        success: true,
        cloudbeds_reservation_ids: ['EXT-TEST-1'],
      });
      expect(pmsStub.createReservation).toHaveBeenCalledTimes(1);
      const [room] = await reservationsFor(created.booking_id);
      expect(room.status).toBe(ReservationStatus.ACTIVE);
    });
  });
});
