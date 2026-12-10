/* global beforeEach, describe, expect, it, jest */
import { ReservationPaymentStatus } from '@/dtos/enum/ReservationPaymentStatus';
import { ReservationStatus } from '@/dtos/enum/ReservationStatus';
import { SessionType } from '@/dtos/enum/SessionType';
import { BadRequestError } from '@/errors/BadRequestError';
import { PmsBookingOutcomeUnknownError } from '@/errors/PmsBookingOutcomeUnknownError';
import { WrittenConfirmationRefusedError } from '@/errors/WrittenConfirmationRefusedError';
import { CreateRoomReservationRequest } from '@/models/request/roomReservation';
import { PMSQuote } from '@/pms/types/Quote';
import { ReservationRepository } from '@/repositories/ReservationRepository';
import { installPgMemTestContext } from '@/test/db/createPgMemTestContext';
import { RESERVATION_FLOW_FIXTURE_IDS } from '@/test/fixtures/reservationFlowFixture';
import { createTestRoomReservationService } from '@/test/stubs/createTestRoomReservationService';
import { StubPmsReservationService } from '@/test/stubs/StubPmsReservationService';
import { PaymentProvider, PmsProvider } from '@/types/enums';
import dayjs from 'dayjs';
import { RoomReservationService } from '../roomReservationService';

const { hotelId, assistantPhoneNumber } = RESERVATION_FLOW_FIXTURE_IDS;
const THREAD_ID = '1a181de4abf562b1';
const SESSION_ID = '88888888-8888-8888-8888-888888888888';
const NOTE_PATTERN =
  /^Booked by Email AI on the guest's written confirmation of \d{1,2} \w{3} \d{4}\. No payment taken\.$/;

const FF_QUOTE: PMSQuote = {
  base_rate: 180,
  taxes: 12.6,
  fees: 0,
  total_amount: 192.6,
  amountCharged: 192.6,
  currency: 'EUR',
  rate_id: 'rate-ff',
  rate_code: 'rate-ff',
  rate_short_name: 'FF',
  rate_name: 'Fully Flexible',
};

describe('confirmReservationWithoutPayment', () => {
  const ctx = installPgMemTestContext();
  let service: RoomReservationService;
  let pms: StubPmsReservationService;

  const setUp = async (
    quote: PMSQuote = FF_QUOTE,
    reservationRepository?: ReservationRepository,
  ) => {
    pms = new StubPmsReservationService({ quote });
    pms.createReservation.mockResolvedValue({
      reservation_id: 'mews-res-1',
      external_public_id: '3610',
    });
    ({ service } = createTestRoomReservationService({
      externalStubs: { pmsReservationService: pms },
      knex: ctx.knex,
      reservationRepository,
    }));
  };

  beforeEach(async () => {
    await ctx.knex('hotels').where({ id: hotelId }).update({
      pms_provider: PmsProvider.MEWS,
      payment_provider: PaymentProvider.MEWS,
      timezone: 'Europe/Berlin',
    });
    await ctx
      .knex('hotel_configurations')
      .where({ hotel_id: hotelId })
      .update({
        rate_code_config: JSON.stringify({
          full_deposit: ['NE'],
          book_without_payment: { rates: ['FF', 'FFiF'] },
        }),
      });
    await setUp();
  });

  const stay = (): CreateRoomReservationRequest => ({
    check_in: dayjs().add(30, 'day').format('YYYY-MM-DD'),
    check_out: dayjs().add(32, 'day').format('YYYY-MM-DD'),
    room_id: 101,
    num_adults: 2,
    rate_code: 'FF',
    customer_first_name: 'Anna',
    customer_last_name: 'Schmidt',
    customer_email: 'anna@example.com',
    customer_phone_number: '',
    session_type: SessionType.EMAIL,
  });

  const confirm = (
    reservation = stay(),
    quotedTotal = 192.6,
    sessionType = SessionType.EMAIL,
  ) =>
    service.confirmReservationWithoutPayment(
      { kind: 'single', reservation, quotedTotal },
      THREAD_ID,
      assistantPhoneNumber,
      SESSION_ID,
      sessionType,
    );

  const reservationRows = () =>
    ctx.knex('reservations').where({ hotel_id: hotelId });

  it('books the stay in the PMS with no payment and returns its confirmation number', async () => {
    const result = await confirm();

    expect(result).toMatchObject({
      status: 'booked',
      confirmation_numbers: ['3610'],
      total_amount: 192.6,
    });
    expect(pms.createReservation).toHaveBeenCalledTimes(1);
    expect(pms.createReservation.mock.calls[0][0].notes_from_partner).toMatch(
      NOTE_PATTERN,
    );

    const [row] = await reservationRows();
    expect(row).toMatchObject({
      status: ReservationStatus.ACTIVE,
      payment_status: ReservationPaymentStatus.NOT_APPLICABLE,
      external_id: 'mews-res-1',
      phone_number: THREAD_ID,
    });
    expect(row.notes_from_partner).toMatch(NOTE_PATTERN);
    expect(row.auto_charge).toBeNull();
    expect(await ctx.knex('payments')).toHaveLength(0);
    const [quoteRow] = await ctx
      .knex('quotes')
      .where({ reservation_id: row.id });
    expect(Number(quoteRow.amount_charged)).toBe(0);
  });

  it('returns the booking already made when the guest confirms the same stay again', async () => {
    const reservation = stay();
    const first = await confirm(reservation);

    const second = await confirm(reservation);

    expect(second).toMatchObject({
      status: 'already_booked',
      booking_id: first.booking_id,
      confirmation_numbers: ['3610'],
    });
    expect(pms.createReservation).toHaveBeenCalledTimes(1);
    expect(await reservationRows()).toHaveLength(1);
  });

  it('finds the booking again when the stay was confirmed with check-out on the check-in day', async () => {
    const reservation = { ...stay(), check_out: stay().check_in };
    const first = await confirm(reservation);

    const second = await confirm(reservation);

    expect(second).toMatchObject({
      status: 'already_booked',
      booking_id: first.booking_id,
    });
    expect(pms.createReservation).toHaveBeenCalledTimes(1);
  });

  it('refuses a rate the hotel does not book on a written confirmation, leaving nothing behind', async () => {
    await setUp({
      ...FF_QUOTE,
      rate_id: 'rate-ne',
      rate_code: 'rate-ne',
      rate_short_name: 'NE',
      rate_name: 'Nicht Erstattbar',
    });

    await expect(confirm()).rejects.toThrow(WrittenConfirmationRefusedError);
    expect(pms.createReservation).not.toHaveBeenCalled();
    expect(await reservationRows()).toHaveLength(0);
  });

  it('refuses when the price changed since the quote', async () => {
    await expect(confirm(stay(), 180)).rejects.toThrow(
      'The price has changed since the quote',
    );
    expect(pms.createReservation).not.toHaveBeenCalled();
    expect(await reservationRows()).toHaveLength(0);
  });

  it('refuses outside an email conversation', async () => {
    await expect(confirm(stay(), 192.6, SessionType.SMS)).rejects.toThrow(
      BadRequestError,
    );
    expect(await reservationRows()).toHaveLength(0);
  });

  it('refuses at a hotel not on Mews', async () => {
    await ctx
      .knex('hotels')
      .where({ id: hotelId })
      .update({ pms_provider: PmsProvider.CLOUDBEDS });

    await expect(confirm()).rejects.toThrow(
      'booking on a written confirmation is only available for Mews hotels',
    );
  });

  it('cancels the Daisy booking when the PMS refuses it, so a new confirmation can book again', async () => {
    pms.createReservation.mockRejectedValueOnce(new Error('Mews is down'));

    await expect(confirm()).rejects.toThrow('Mews is down');
    const [failed] = await reservationRows();
    expect(failed.status).toBe(ReservationStatus.CANCELLED);

    const retry = await confirm();
    expect(retry.status).toBe('booked');
  });

  it('refuses a different request for a stay the thread already booked', async () => {
    await confirm();

    await expect(confirm({ ...stay(), room_id: 102 })).rejects.toThrow(
      'This conversation already has booking',
    );
    expect(pms.createReservation).toHaveBeenCalledTimes(1);
  });

  it("refuses once the hotel's same-day cutoff has passed, leaving nothing booked", async () => {
    const now = dayjs().tz('Europe/Berlin');
    const twoHoursAgo = now.subtract(2, 'hour');
    await ctx
      .knex('hotel_configurations')
      .where({ hotel_id: hotelId })
      .update({
        same_day_booking_configuration: JSON.stringify({
          allow_same_day_checkin: true,
          cutoff_time: twoHoursAgo.isSame(now, 'day')
            ? twoHoursAgo.format('HH:mm')
            : '00:00',
          transfer_to_manager_for_same_day: false,
        }),
      });

    await expect(
      confirm({
        ...stay(),
        check_in: now.format('YYYY-MM-DD'),
        check_out: now.add(1, 'day').format('YYYY-MM-DD'),
      }),
    ).rejects.toThrow('Same-day reservations are not allowed after');
    expect(pms.createReservation).not.toHaveBeenCalled();
    const [row] = await reservationRows();
    expect(row.status).toBe(ReservationStatus.CANCELLED);
  });

  describe('when Mews may have booked the stay but Daisy could not confirm it', () => {
    const expectHeldAndNotBookedAgain = async () => {
      const [row] = await reservationRows();
      expect(row.status).toBe(ReservationStatus.FAILED);

      await expect(confirm()).rejects.toThrow(
        "could not be confirmed, and the hotel's staff are checking it",
      );
      expect(pms.createReservation).toHaveBeenCalledTimes(1);
    };

    it('holds the rooms for staff when Mews gives no answer', async () => {
      pms.createReservation.mockRejectedValueOnce(
        new PmsBookingOutcomeUnknownError(),
      );

      await expect(confirm()).rejects.toThrow(
        "Mews didn't confirm this booking",
      );
      await expectHeldAndNotBookedAgain();
    });

    it('holds the rooms when the Mews reservation id could not be saved', async () => {
      const reservationRepository = new ReservationRepository(ctx.knex);
      const update = reservationRepository.update.bind(reservationRepository);
      jest
        .spyOn(reservationRepository, 'update')
        .mockImplementation(async (id, data, trx) => {
          if (data.external_id) throw new Error('database unavailable');
          return update(id, data, trx);
        });
      await setUp(FF_QUOTE, reservationRepository);

      await expect(confirm()).rejects.toThrow(PmsBookingOutcomeUnknownError);
      await expectHeldAndNotBookedAgain();
    });

    it('holds the rooms when they could not be marked active', async () => {
      jest
        .spyOn(service, 'updateReservationStatus')
        .mockRejectedValueOnce(new Error('database unavailable'));

      await expect(confirm()).rejects.toThrow(PmsBookingOutcomeUnknownError);
      await expectHeldAndNotBookedAgain();
    });
  });

  it('books several rooms on listed rates as one booking', async () => {
    const reservation = stay();
    const result = await service.confirmReservationWithoutPayment(
      {
        kind: 'multi',
        reservation: {
          check_in: reservation.check_in,
          check_out: reservation.check_out,
          room_ids: [101, 102],
          people_per_room: {
            101: [{ num_adults: 2, num_children: 0 }],
            102: [{ num_adults: 1, num_children: 0 }],
          },
          rate_code: 'FF',
          customer_first_name: 'Anna',
          customer_last_name: 'Schmidt',
          customer_email: 'anna@example.com',
          customer_phone_number: '',
          session_type: SessionType.EMAIL,
        },
        quotedTotal: 385.2,
      },
      THREAD_ID,
      assistantPhoneNumber,
      SESSION_ID,
      SessionType.EMAIL,
    );

    expect(result).toMatchObject({ status: 'booked', total_amount: 385.2 });
    const rows = await reservationRows();
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.status === ReservationStatus.ACTIVE)).toBe(true);
  });
});
