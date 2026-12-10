/**
 * An email guest can get a secure link before giving a name or a phone number:
 * the review page collects them. Until then the email thread's id stands in for
 * the phone on the customer row, nothing is validated with Twilio, nothing is
 * written to the PMS, and the review page shows an empty phone field.
 */
import { SessionType } from '@/dtos/enum/SessionType';
import { installPgMemTestContext } from '@/test/db/createPgMemTestContext';
import { RESERVATION_FLOW_FIXTURE_IDS } from '@/test/fixtures/reservationFlowFixture';
import {
  mockValidatePhoneWithTwilio,
  resetTwilioValidationMock,
} from '@/test/mocks/mockTwilio';
import { createTestRoomReservationService } from '@/test/stubs/createTestRoomReservationService';
import { StubPmsReservationService } from '@/test/stubs/StubPmsReservationService';
import { RoomReservationService } from '../roomReservationService';

const THREAD_ID = '1a181de4abf562b1';

describe('email reservation without customer details', () => {
  const ctx = installPgMemTestContext();

  let service: RoomReservationService;
  let pmsStub: StubPmsReservationService;

  beforeEach(() => {
    resetTwilioValidationMock();
    pmsStub = new StubPmsReservationService();
    ({ service } = createTestRoomReservationService({
      knex: ctx.knex,
      externalStubs: { pmsReservationService: pmsStub },
    }));
  });

  function create(
    customer: Record<string, unknown>,
    sessionType: SessionType = SessionType.EMAIL,
    callerId = THREAD_ID,
  ) {
    return service.createSingleRoomReservation(
      {
        check_in: '2099-01-07',
        check_out: '2099-01-09',
        num_adults: 2,
        room_id: 101,
        session_type: sessionType,
        ...customer,
      } as never,
      callerId,
      RESERVATION_FLOW_FIXTURE_IDS.assistantPhoneNumber,
      '77777777-7777-7777-7777-777777777777',
      sessionType,
    );
  }

  async function customerOf(bookingId: string) {
    const reservation = await ctx
      .knex('reservations')
      .where({ booking_id: bookingId })
      .first();
    const customer = await ctx
      .knex('customers')
      .where({ id: reservation.customer_id })
      .first();
    return { reservation, customer };
  }

  it('creates an inactive reservation and a link with no name and no phone', async () => {
    const created = await create({});

    const { reservation, customer } = await customerOf(created.booking_id);
    expect(reservation).toMatchObject({
      status: 'INACTIVE',
      type: 'EMAIL',
      phone_number: THREAD_ID,
    });
    expect(customer.first_name).toBeNull();
    expect(customer.last_name).toBeNull();
    expect(customer.phone_number).toBe(THREAD_ID);
    // The link is `secureUrl` or, when payment is externally managed, `payment_link`.
    const link = created as { secureUrl?: string; payment_link?: string };
    expect(link.secureUrl ?? link.payment_link).toMatch(/\/test_hotel\//);
  });

  it('writes nothing to the PMS and validates no phone with Twilio', async () => {
    await create({});

    expect(pmsStub.createReservation).not.toHaveBeenCalled();
    expect(mockValidatePhoneWithTwilio).not.toHaveBeenCalled();
  });

  it('keeps a name and a phone the guest did give', async () => {
    const created = await create({
      customer_first_name: 'Priya',
      customer_last_name: 'Shah',
      customer_phone_number: '+15559876543',
    });

    const { customer } = await customerOf(created.booking_id);
    expect(customer).toMatchObject({
      first_name: 'Priya',
      last_name: 'Shah',
      phone_number: '15559876543',
    });
    expect(mockValidatePhoneWithTwilio).not.toHaveBeenCalled();
  });

  it('falls back to the thread id when the phone is not a phone number', async () => {
    const created = await create({ customer_phone_number: 'call me' });

    const { customer } = await customerOf(created.booking_id);
    expect(customer.phone_number).toBe(THREAD_ID);
  });

  it.each([['123'], ['1234567890123456']])(
    'falls back to the thread id when the phone %s is too short or too long',
    async (phone) => {
      const created = await create({ customer_phone_number: phone });

      const { customer } = await customerOf(created.booking_id);
      expect(customer.phone_number).toBe(THREAD_ID);
    },
  );

  it.each([
    ['SMS', SessionType.SMS, '+15559876543'],
    ['CHAT', SessionType.CHAT, '11111111-1111-1111-1111-111111111111'],
  ])(
    'still requires name and phone for a %s session',
    async (_label, sessionType, callerId) => {
      await expect(create({}, sessionType, callerId)).rejects.toThrow();
      expect(
        await ctx.knex('reservations').where({ phone_number: callerId }),
      ).toHaveLength(0);
    },
  );

  describe('review page', () => {
    async function reviewIdOf(bookingId: string): Promise<string> {
      const review = await ctx
        .knex('booking_reviews')
        .where({ booking_id: bookingId })
        .first();
      return review.reservation_review_id;
    }

    it('shows an empty phone, not the thread id', async () => {
      const created = await create({});

      const details = await service.getReservationDetailsByReviewId(
        await reviewIdOf(created.booking_id),
      );

      expect(details.customer?.phone_number).toBeNull();
    });

    it('shows the phone the guest gave', async () => {
      const created = await create({ customer_phone_number: '+15559876543' });

      const details = await service.getReservationDetailsByReviewId(
        await reviewIdOf(created.booking_id),
      );

      expect(details.customer?.phone_number).toBe('15559876543');
    });
  });
});
