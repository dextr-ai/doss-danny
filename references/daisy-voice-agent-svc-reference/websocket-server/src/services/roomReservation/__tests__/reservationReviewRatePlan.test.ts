import { SessionType } from '@/dtos/enum/SessionType';
import { PMSQuote } from '@/pms/types/Quote';
import { ReservationRepository } from '@/repositories/ReservationRepository';
import { installPgMemTestContext } from '@/test/db/createPgMemTestContext';
import { RESERVATION_FLOW_FIXTURE_IDS } from '@/test/fixtures/reservationFlowFixture';
import { createTestRoomReservationService } from '@/test/stubs/createTestRoomReservationService';
import { StubPmsReservationService } from '@/test/stubs/StubPmsReservationService';
import { PmsProvider } from '@/types/enums';
import { RoomReservationService } from '../roomReservationService';

const standardQuote: PMSQuote = {
  amountCharged: 0,
  base_rate: 159,
  fees: 0,
  taxes: 23.85,
  total_amount: 182.85,
};

const weekdaySavingsQuote: PMSQuote = {
  amountCharged: 0,
  base_rate: 135.15,
  fees: 0,
  taxes: 20.29,
  total_amount: 155.44,
  rate_id: '91234',
  rate_code: 'Weekday Savings',
  standard_total: 159,
};

describe('getReservationDetailsByReviewId quote rate plan', () => {
  const ctx = installPgMemTestContext();
  let service: RoomReservationService;
  let pms: StubPmsReservationService;

  beforeEach(() => {
    pms = new StubPmsReservationService();
    const reservationRepository = new ReservationRepository(ctx.knex);
    // pg-mem returns json columns as text; Postgres returns quote_object parsed.
    const findForReview =
      reservationRepository.findReservationsByBookingIdForHotel.bind(
        reservationRepository,
      );
    jest
      .spyOn(reservationRepository, 'findReservationsByBookingIdForHotel')
      .mockImplementation(async (bookingId, hotelId) =>
        (await findForReview(bookingId, hotelId)).map((reservation) =>
          typeof reservation.quote?.quote_object === 'string'
            ? {
                ...reservation,
                quote: {
                  ...reservation.quote,
                  quote_object: JSON.parse(reservation.quote.quote_object),
                },
              }
            : reservation,
        ),
      );
    service = createTestRoomReservationService({
      externalStubs: { pmsReservationService: pms },
      knex: ctx.knex,
      reservationRepository,
    }).service;
  });

  async function setPmsProvider(provider: PmsProvider) {
    await ctx
      .knex('hotels')
      .where({ id: RESERVATION_FLOW_FIXTURE_IDS.hotelId })
      .update({ pms_provider: provider });
  }

  async function reviewIdForBooking(bookingId: string): Promise<string> {
    const row = await ctx
      .knex('booking_reviews')
      .where({ booking_id: bookingId })
      .first();
    return row.reservation_review_id;
  }

  async function createSingleRoomReviewId(quote: PMSQuote): Promise<string> {
    pms.getQuote.mockResolvedValueOnce(quote);
    const created = await service.createSingleRoomReservation(
      {
        check_in: '2099-01-07',
        check_out: '2099-01-09',
        customer_first_name: 'Test',
        customer_last_name: 'Guest',
        customer_phone_number: '+15559876543',
        num_adults: 2,
        room_id: 101,
        session_type: SessionType.SMS,
      } as any,
      '+15559876543',
      RESERVATION_FLOW_FIXTURE_IDS.assistantPhoneNumber,
      '77777777-7777-7777-7777-777777777777',
      SessionType.SMS,
    );
    return reviewIdForBooking(created.booking_id);
  }

  async function createMultiRoomReviewId(quotes: PMSQuote[]): Promise<string> {
    quotes.forEach((quote) => pms.getQuote.mockResolvedValueOnce(quote));
    const roomIds = quotes.map((_quote, i) => 101 + i);
    const created = await service.createMultiRoomReservation(
      {
        check_in: '2099-01-07',
        check_out: '2099-01-09',
        customer_first_name: 'Test',
        customer_last_name: 'Guest',
        customer_phone_number: '+15559876543',
        people_per_room: Object.fromEntries(
          roomIds.map((roomId) => [
            String(roomId),
            [{ num_adults: 2, num_children: 0 }],
          ]),
        ),
        room_ids: roomIds,
        session_type: SessionType.SMS,
      } as any,
      '+15559876543',
      RESERVATION_FLOW_FIXTURE_IDS.assistantPhoneNumber,
      '77777777-7777-7777-7777-777777777777',
      SessionType.SMS,
    );
    return reviewIdForBooking(created.reservations[0].booking_id.split('_')[0]);
  }

  it('returns the public plan name and the standard room total for a Cloudbeds hotel', async () => {
    const reviewId = await createSingleRoomReviewId(weekdaySavingsQuote);
    await setPmsProvider(PmsProvider.CLOUDBEDS);

    const { quote } = await service.getReservationDetailsByReviewId(reviewId);

    expect(quote).toMatchObject({
      base_rate: 135.15,
      rate_code: 'Weekday Savings',
      standard_total: 159,
    });
  });

  it('leaves the quote unchanged when the room is on the standard plan', async () => {
    const reviewId = await createSingleRoomReviewId({
      ...standardQuote,
      rate_id: '90000',
      rate_code: null,
      standard_total: 159,
    });
    await setPmsProvider(PmsProvider.CLOUDBEDS);

    const { quote } = await service.getReservationDetailsByReviewId(reviewId);

    expect(quote).not.toHaveProperty('rate_code');
    expect(quote).not.toHaveProperty('standard_total');
  });

  it('leaves the quote unchanged for a quote saved without a rate plan', async () => {
    const reviewId = await createSingleRoomReviewId(standardQuote);
    await setPmsProvider(PmsProvider.CLOUDBEDS);

    const { quote } = await service.getReservationDetailsByReviewId(reviewId);

    expect(quote).not.toHaveProperty('rate_code');
    expect(quote).not.toHaveProperty('standard_total');
  });

  it('does not expose a rate code from a non-Cloudbeds PMS', async () => {
    const reviewId = await createSingleRoomReviewId({
      ...standardQuote,
      rate_code: 'BAR',
    });
    await setPmsProvider(PmsProvider.STAYNTOUCH);

    const { quote } = await service.getReservationDetailsByReviewId(reviewId);

    expect(quote).not.toHaveProperty('rate_code');
    expect(quote).not.toHaveProperty('standard_total');
  });

  it('returns a null standard total when Cloudbeds did not price the standard plan', async () => {
    const reviewId = await createSingleRoomReviewId({
      ...weekdaySavingsQuote,
      standard_total: null,
    });
    await setPmsProvider(PmsProvider.CLOUDBEDS);

    const { quote } = await service.getReservationDetailsByReviewId(reviewId);

    expect(quote).toMatchObject({
      rate_code: 'Weekday Savings',
      standard_total: null,
    });
  });

  it('sums the standard totals of a multi-room booking, counting a standard-plan room at its own price', async () => {
    const reviewId = await createMultiRoomReviewId([
      weekdaySavingsQuote,
      { ...standardQuote, rate_id: '90000', rate_code: null },
    ]);
    await setPmsProvider(PmsProvider.CLOUDBEDS);

    const { quote } = await service.getReservationDetailsByReviewId(reviewId);

    expect(quote).toMatchObject({
      base_rate: 294.15,
      rate_code: 'Weekday Savings',
      standard_total: 318,
    });
  });

  it('names each plan once when the rooms are on different plans', async () => {
    const reviewId = await createMultiRoomReviewId([
      weekdaySavingsQuote,
      {
        ...weekdaySavingsQuote,
        base_rate: 120,
        rate_code: 'Stay Longer',
        standard_total: 150,
      },
      weekdaySavingsQuote,
    ]);
    await setPmsProvider(PmsProvider.CLOUDBEDS);

    const { quote } = await service.getReservationDetailsByReviewId(reviewId);

    expect(quote).toMatchObject({
      rate_code: 'Stay Longer, Weekday Savings',
      standard_total: 468,
    });
  });
});
