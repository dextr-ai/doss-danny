jest.mock('@/services/customer/customerService', () => {
  const actual = jest.requireActual('@/services/customer/customerService');
  return {
    __esModule: true,
    ...actual,
    default: { updateCustomer: jest.fn() },
  };
});
jest.mock('@/services/shift4/shift4Service');

import config from '@/config';
import { PaymentStatus } from '@/dtos/enum/PaymentStatus';
import { ReservationStatus } from '@/dtos/enum/ReservationStatus';
import { SessionType } from '@/dtos/enum/SessionType';
import {
  AVS_DECLINED,
  AVS_DECLINED_MESSAGE,
  CARD_DECLINED,
  PaymentDeclinedError,
} from '@/errors/PaymentDeclinedError';
import shift4Service from '@/services/shift4/shift4Service';
import { installPgMemTestContext } from '@/test/db/createPgMemTestContext';
import { RESERVATION_FLOW_FIXTURE_IDS } from '@/test/fixtures/reservationFlowFixture';
import { createTestRoomReservationService } from '@/test/stubs/createTestRoomReservationService';
import { StubPmsReservationService } from '@/test/stubs/StubPmsReservationService';
import { PaymentProvider } from '@/types/enums';
import { Shift4CardTokenRequest, Shift4ResponseCode } from '@/types/shift4';
import dayjs from 'dayjs';
import { Knex } from 'knex';
import { RoomReservationService } from '../roomReservationService';

async function seedShift4Hotel(knex: Knex) {
  const now = new Date();
  await knex('hotels')
    .where({ id: RESERVATION_FLOW_FIXTURE_IDS.hotelId })
    .update({
      payment_provider: PaymentProvider.SHIFT4,
      updated_at: now,
    });
}

function stubFinalizePmsReservations(service: RoomReservationService) {
  return jest
    .spyOn(service as any, 'finalizePmsReservations')
    .mockImplementation(async (...args: unknown[]) => {
      const reservations = args[0] as Array<{ id: string }>;
      for (const reservation of reservations) {
        // eslint-disable-next-line no-await-in-loop
        await (service as any).reservationRepository.update(reservation.id, {
          status: ReservationStatus.ACTIVE,
        });
      }
      return reservations.map((reservation) => ({
        ...reservation,
        status: ReservationStatus.ACTIVE,
        external_id: 'EXT-TEST-1',
      }));
    });
}

function buildCardTokenData(
  paymentId: string,
  overrides: Partial<Shift4CardTokenRequest> = {},
): Shift4CardTokenRequest {
  return {
    payment_id: paymentId,
    i4go_response: 'ok',
    i4go_responsecode: '00',
    i4go_maskedcard: '411111******1111',
    i4go_uniqueid: 'unique-token-1',
    i4go_expirationmonth: '12',
    i4go_expirationyear: '2030',
    i4go_cardtype: 'VISA',
    i4go_utoken: 'utoken-1',
    ...overrides,
  };
}

function approvedSaleResponse(transactionId = 'txn-approved-1') {
  return {
    result: [
      {
        merchant: { mid: 1, name: 'Test Merchant' },
        server: { name: 'test-server' },
        transaction: {
          authorizationCode: 'AUTH123',
          authSource: 'test',
          hostResponse: {
            reasonCode: '00',
            reasonDescription: 'Approved',
            reattemptPermission: 'N',
          },
          invoice: 'INV123',
          responseCode: Shift4ResponseCode.APPROVED,
          retrievalReference: 'RRN123',
          saleFlag: 'S',
          cardOnFile: { transactionId },
        },
        card: {
          present: 'N',
          token: { value: 'unique-token-1' },
          type: 'VISA',
          number: '411111******1111',
          expirationDate: 1230,
        },
      },
    ],
  } as any;
}

function declinedSaleResponse(
  responseCode: string,
  hostResponse: { reasonCode: string; reasonDescription: string },
  avsResult = 'N',
) {
  const res = approvedSaleResponse();
  res.result[0].transaction = {
    ...res.result[0].transaction,
    authorizationCode: '',
    responseCode,
    hostResponse: { ...hostResponse, reattemptPermission: 'N' },
    avs: {
      result: avsResult,
      streetVerified: 'N',
      postalCodeVerified: 'N',
      valid: avsResult === 'N' ? 'N' : 'Y',
    },
  };
  return res;
}

describe('Shift4 deposit decline', () => {
  const ctx = installPgMemTestContext();

  const checkIn = () => dayjs().add(7, 'day').format('YYYY-MM-DD');
  const checkOut = () => dayjs().add(9, 'day').format('YYYY-MM-DD');
  const sessionId = '88888888-8888-8888-8888-888888888888';

  beforeEach(async () => {
    await seedShift4Hotel(ctx.knex);
    config.HOTEL_SHIFT4_CONFIG = {
      ...config.HOTEL_SHIFT4_CONFIG,
      [RESERVATION_FLOW_FIXTURE_IDS.hotelId]: {
        authToken: 'test-auth-token',
        accessToken: 'test-access-token',
      },
    };
    jest.clearAllMocks();
  });

  async function setup() {
    const stubPmsService = new StubPmsReservationService({
      quote: {
        amountCharged: 100,
        base_rate: 80,
        fees: 10,
        taxes: 10,
        total_amount: 100,
      },
    });
    const { service, externalStubs } = createTestRoomReservationService({
      knex: ctx.knex,
      externalStubs: { pmsReservationService: stubPmsService },
    });
    stubFinalizePmsReservations(service);

    const created = await service.createSingleRoomReservation(
      {
        check_in: checkIn(),
        check_out: checkOut(),
        customer_first_name: 'Jane',
        customer_last_name: 'Doe',
        customer_phone_number: '+15559876543',
        num_adults: 2,
        room_id: 101,
        session_type: SessionType.SMS,
      } as any,
      '+15559876543',
      RESERVATION_FLOW_FIXTURE_IDS.assistantPhoneNumber,
      sessionId,
      SessionType.SMS,
    );
    const bookingReviewRow = await ctx
      .knex('booking_reviews')
      .where({ booking_id: created.booking_id })
      .first();
    const cardTokenData = buildCardTokenData(
      bookingReviewRow.reservation_review_id,
    );
    return { service, externalStubs, cardTokenData };
  }

  async function submitExpectingDecline(
    service: RoomReservationService,
    cardTokenData: Shift4CardTokenRequest,
  ): Promise<PaymentDeclinedError> {
    try {
      await service.processShift4InitialDepositAndCreateReservations(
        cardTokenData,
      );
    } catch (e) {
      return e as PaymentDeclinedError;
    }
    throw new Error('expected the deposit to be declined');
  }

  it('returns a 402 AVS_DECLINED with the guest message on AVS N (host reason 77)', async () => {
    const { service, externalStubs, cardTokenData } = await setup();
    (shift4Service.saleTransaction as jest.Mock).mockResolvedValue(
      declinedSaleResponse('D', {
        reasonCode: '77',
        reasonDescription: 'AVS value N not accepted.',
      }),
    );

    const err = await submitExpectingDecline(service, cardTokenData);

    expect(err).toBeInstanceOf(PaymentDeclinedError);
    expect(err.statusCode).toBe(402);
    expect(err.errorCode).toBe(AVS_DECLINED);
    expect(err.message).toBe(AVS_DECLINED_MESSAGE);
    expect(err.toJSON()).toMatchObject({
      errorCode: AVS_DECLINED,
      statusCode: 402,
    });

    const paymentRow = await ctx
      .knex('payments')
      .where({ hotel_id: RESERVATION_FLOW_FIXTURE_IDS.hotelId })
      .first();
    expect(paymentRow.payment_status).toBe(PaymentStatus.FAILED);

    await new Promise(process.nextTick);
    const sent = (
      externalStubs.telegramNotificationService.sendMessage as jest.Mock
    ).mock.calls
      .map((c) => c[0].content.message)
      .join('\n');
    expect(sent).toContain('Reason: D / AVS N / 77: AVS value N not accepted.');
  });

  it('returns AVS_DECLINED for the sandbox AVS shape (no hostResponse, authorizationCode AVS(N))', async () => {
    const { service, cardTokenData } = await setup();
    const res = approvedSaleResponse();
    res.result[0].transaction = {
      authSource: 'E',
      authorizationCode: 'AVS(N)',
      avs: {
        postalCodeVerified: 'N',
        result: 'N',
        streetVerified: 'N',
        valid: 'N',
      },
      invoice: 'INV123',
      responseCode: 'D',
      saleFlag: 'S',
    };
    (shift4Service.saleTransaction as jest.Mock).mockResolvedValue(res);

    const err = await submitExpectingDecline(service, cardTokenData);

    expect(err).toBeInstanceOf(PaymentDeclinedError);
    expect(err.errorCode).toBe(AVS_DECLINED);
  });

  it('returns CARD_DECLINED for a non-AVS decline', async () => {
    const { service, cardTokenData } = await setup();
    (shift4Service.saleTransaction as jest.Mock).mockResolvedValue(
      declinedSaleResponse(
        'D',
        { reasonCode: '05', reasonDescription: 'Do not honor' },
        'Y',
      ),
    );

    const err = await submitExpectingDecline(service, cardTokenData);

    expect(err).toBeInstanceOf(PaymentDeclinedError);
    expect(err.errorCode).toBe(CARD_DECLINED);
  });

  it('returns the decline again (not an invalid-status 400) when the guest retries on a FAILED payment', async () => {
    const { service, cardTokenData } = await setup();
    (shift4Service.saleTransaction as jest.Mock).mockResolvedValue(
      declinedSaleResponse('D', {
        reasonCode: '77',
        reasonDescription: 'AVS value N not accepted.',
      }),
    );

    const first = await submitExpectingDecline(service, cardTokenData);
    expect(first.errorCode).toBe(AVS_DECLINED);

    const second = await submitExpectingDecline(service, cardTokenData);
    expect(second).toBeInstanceOf(PaymentDeclinedError);
    expect(second.errorCode).toBe(AVS_DECLINED);
    expect(shift4Service.saleTransaction).toHaveBeenCalledTimes(2);
  });

  it('completes the payment when the retry after an AVS decline is approved', async () => {
    const { service, cardTokenData } = await setup();
    (shift4Service.saleTransaction as jest.Mock)
      .mockResolvedValueOnce(
        declinedSaleResponse('D', {
          reasonCode: '77',
          reasonDescription: 'AVS value N not accepted.',
        }),
      )
      .mockResolvedValueOnce(approvedSaleResponse());

    await submitExpectingDecline(service, cardTokenData);
    await service.processShift4InitialDepositAndCreateReservations(
      cardTokenData,
    );

    const paymentRow = await ctx
      .knex('payments')
      .where({ hotel_id: RESERVATION_FLOW_FIXTURE_IDS.hotelId })
      .first();
    expect(paymentRow.payment_status).toBe(PaymentStatus.COMPLETED);
  });
});
