import { PaymentStatus } from '@/dtos/enum/PaymentStatus';
import { SessionType } from '@/dtos/enum/SessionType';
import { Payment } from '@/models/Payment';
import { SMSNotificationService } from '@/services/notification/smsNotificationService';
import { NotificationPayload } from '@/services/notification/types';
import { installPgMemTestContext } from '@/test/db/createPgMemTestContext';
import { createTestPaymentService } from '@/test/stubs/createTestPaymentService';
import { Country, PaymentProvider } from '@/types/enums';
import { PaymentMetadata } from '@/types/payment';
import { PaymentService } from '../paymentService';

const DEFAULT_SMS_NUMBER = '+15559990000';
const HOTEL_ID = '978517d7-1298-4e2d-96aa-d3e66ba97ac7';
const HOTEL_SMS_NUMBER = '+15551110000';
const PAYMENT_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const GUEST_PHONE = '+15552220000';
const TWILIO_CONFIGURATION = {
  twilioAccountSid: 'AC_test',
  twilioAuthToken: 'auth_test',
};

jest.mock('@/config', () => {
  const actual = jest.requireActual('@/config').default;
  return {
    __esModule: true,
    default: { ...actual, DEFAULT_SMS_NUMBER: '+15559990000' },
  };
});

describe('PaymentService payment SMS sender number', () => {
  const ctx = installPgMemTestContext();
  let paymentService: PaymentService;
  let sendMessage: jest.Mock;

  beforeEach(() => {
    sendMessage = jest.fn().mockResolvedValue('sms_test_sid');
    paymentService = createTestPaymentService({
      knex: ctx.knex,
      externalStubs: {
        smsService: { sendMessage } as unknown as SMSNotificationService,
      },
    }).paymentService;
  });

  const sentPayload = (): NotificationPayload => sendMessage.mock.calls[0][0];

  const makeMetadata = (hotelId: string): PaymentMetadata => ({
    payment_id: PAYMENT_ID,
    check_in: '2026-12-01',
    check_out: '2026-12-03',
    num_adults: 2,
    num_children: 0,
    room_count: 1,
    reservation_type: SessionType.CALL,
    hotel_id: hotelId,
    customer_phone: GUEST_PHONE,
    hotel_name: 'Test Hotel',
    hotel_phone_number: '+15553330000',
    hotel_sms_number: HOTEL_SMS_NUMBER,
    hotel_url: 'https://hotel.example.com',
    hotel_country: Country.US,
    payment_provider: PaymentProvider.STRIPE,
  });

  const makePayment = (hotelId: string): Payment => ({
    id: PAYMENT_ID,
    hotel_id: hotelId,
    payment_link: 'https://pay.example.com/link',
    amount_charged: 200,
    payment_status: PaymentStatus.PENDING,
    currency: 'usd',
    payment_provider: PaymentProvider.STRIPE,
    created_at: new Date(),
    updated_at: new Date(),
  });

  const sendPaymentLink = (useDefaultSmsNumber: boolean) =>
    paymentService.sendPaymentNotifications(
      'session-1',
      makePayment(HOTEL_ID),
      SessionType.CALL,
      makeMetadata(HOTEL_ID),
      GUEST_PHONE,
      false,
      'review-1',
      TWILIO_CONFIGURATION,
      useDefaultSmsNumber,
    );

  const sendReminder = (useDefaultSmsNumber: boolean) =>
    paymentService.sendPaymentReminderSMS(
      PAYMENT_ID,
      GUEST_PHONE,
      'Guest',
      'Test Hotel',
      'https://pay.example.com/link',
      10,
      '+15553330000',
      2,
      HOTEL_SMS_NUMBER,
      Country.US,
      'session-1',
      SessionType.CALL,
      false,
      HOTEL_ID,
      undefined,
      TWILIO_CONFIGURATION,
      useDefaultSmsNumber,
    );

  it('sends the payment link from DEFAULT_SMS_NUMBER when use_default_sms_number is on', async () => {
    await sendPaymentLink(true);

    expect(sentPayload().content).toMatchObject({
      from: DEFAULT_SMS_NUMBER,
      twilioConfiguration: TWILIO_CONFIGURATION,
    });
  });

  it("sends the payment link from the hotel's own sms_number when use_default_sms_number is off", async () => {
    await sendPaymentLink(false);

    expect(sentPayload().content).toMatchObject({ from: HOTEL_SMS_NUMBER });
  });

  it('sends the payment reminder from DEFAULT_SMS_NUMBER when use_default_sms_number is on', async () => {
    await sendReminder(true);

    expect(sentPayload().content).toMatchObject({
      from: DEFAULT_SMS_NUMBER,
      twilioConfiguration: TWILIO_CONFIGURATION,
    });
  });

  it("sends the payment reminder from the hotel's own sms_number when use_default_sms_number is off", async () => {
    await sendReminder(false);

    expect(sentPayload().content).toMatchObject({ from: HOTEL_SMS_NUMBER });
  });
});
