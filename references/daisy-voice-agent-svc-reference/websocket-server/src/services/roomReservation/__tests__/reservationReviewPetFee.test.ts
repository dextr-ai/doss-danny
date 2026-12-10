import { SessionType } from '@/dtos/enum/SessionType';
import { PMSQuote } from '@/pms/types/Quote';
import { ReservationRepository } from '@/repositories/ReservationRepository';
import { installPgMemTestContext } from '@/test/db/createPgMemTestContext';
import { RESERVATION_FLOW_FIXTURE_IDS } from '@/test/fixtures/reservationFlowFixture';
import { createTestRoomReservationService } from '@/test/stubs/createTestRoomReservationService';
import { StubPmsReservationService } from '@/test/stubs/StubPmsReservationService';
import { PlatformPricing } from '@/types/reservation';
import { RoomReservationService } from '../roomReservationService';

function quoteWithPlatformPricing(
  platform_pricing: PlatformPricing | null | undefined,
): PMSQuote {
  return {
    amountCharged: 0,
    base_rate: 200,
    fees: 45,
    taxes: 30,
    total_amount: 275,
    ...(platform_pricing !== undefined && { platform_pricing }),
  };
}

describe('getReservationDetailsByReviewId quote pet fee', () => {
  const ctx = installPgMemTestContext();
  let service: RoomReservationService;
  let pms: StubPmsReservationService;

  beforeEach(() => {
    pms = new StubPmsReservationService();
    service = createTestRoomReservationService({
      externalStubs: { pmsReservationService: pms },
      knex: ctx.knex,
      reservationRepository: new ReservationRepository(ctx.knex),
    }).service;
  });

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
        num_pets: 1,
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

  it('returns the tax-inclusive pet fee of a single room', async () => {
    const reviewId = await createSingleRoomReviewId(
      quoteWithPlatformPricing({ tax_rate: 0.15, pet_fee_incl_tax: 45 }),
    );

    const { quote } = await service.getReservationDetailsByReviewId(reviewId);

    expect(quote.pet_fee).toBe(45);
  });

  it('sums the pet fee across the rooms of a multi-room booking', async () => {
    const reviewId = await createMultiRoomReviewId([
      quoteWithPlatformPricing({ pet_fee_incl_tax: 45.1 }),
      quoteWithPlatformPricing({ pet_fee_incl_tax: 30.2 }),
      quoteWithPlatformPricing({ tax_rate: 0.15 }),
    ]);

    const { quote } = await service.getReservationDetailsByReviewId(reviewId);

    expect(quote.pet_fee).toBe(75.3);
  });

  it('returns 0 for a quote saved without platform pricing', async () => {
    const reviewId = await createSingleRoomReviewId(
      quoteWithPlatformPricing(undefined),
    );

    const { quote } = await service.getReservationDetailsByReviewId(reviewId);

    expect(quote.pet_fee).toBe(0);
  });

  it('returns 0 when the room type charges no pet fee', async () => {
    const reviewId = await createSingleRoomReviewId(
      quoteWithPlatformPricing({ tax_rate: 0.15, pet_fee_incl_tax: 0 }),
    );

    const { quote } = await service.getReservationDetailsByReviewId(reviewId);

    expect(quote.pet_fee).toBe(0);
  });
});
