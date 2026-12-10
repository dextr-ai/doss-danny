/* global beforeEach, describe, expect, it, jest */
import { TwilioError } from '@/errors/TwilioError';
import {
  BUSINESS_INQUIRY_SMS_TIMEOUT_MS,
  BusinessInquirySmsService,
} from '@/services/escalation/businessInquirySmsService';
import { HotelService } from '@/services/hotel/hotelService';
import { HotelConfigurationService } from '@/services/hotelConfiguration/hotelConfigurationService';
import { SMSNotificationService } from '@/services/notification/smsNotificationService';
import { Country } from '@/types/enums';
import { KpiStat, logKpi } from '@/utils/kpiLogger';
import logger from '@/utils/logger';

jest.mock('@/utils/kpiLogger', () => {
  const actual = jest.requireActual('@/utils/kpiLogger');
  return { ...actual, logKpi: jest.fn() };
});

jest.mock('@/utils/logger', () => ({
  __esModule: true,
  default: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.mock('@/config', () => {
  const actual = jest.requireActual('@/config').default;
  return {
    __esModule: true,
    default: { ...actual, DEFAULT_SMS_NUMBER: '+15559990000' },
  };
});

const HOTEL_ID = 'hotel-1';
const TWILIO = { twilioAccountSid: 'AC123', twilioAuthToken: 'token' };
const HOTEL = {
  id: HOTEL_ID,
  name: 'The 1850 Hotel',
  country: Country.US,
  sms_number: '+15550009999',
  assistant_phone_number: '15550001111',
  internal_phone_number: '+15550002222',
};
const STAFF_1 = '+15550104444';
const STAFF_2 = '+15550105555';
const FORWARDING = {
  enabled: true,
  default_phone_number: '+15550106666',
  rules: [],
};
const DETAILS = {
  callerName: 'Pat Vendor',
  company: 'Blue Ridge Linens',
  callbackNumber: '+15550107777',
  reason: 'linen service',
};
const TEXT =
  'Business inquiry (The 1850 Hotel): Pat Vendor, Blue Ridge Linens, +15550107777, linen service';

function makeService(
  options: {
    hotel?: Record<string, unknown>;
    configuration?: Record<string, unknown> | null;
    businessInquirySms?: unknown;
    send?: jest.Mock;
    getHotelById?: jest.Mock;
  } = {},
) {
  const getHotelById =
    options.getHotelById ??
    jest.fn().mockResolvedValue({ ...HOTEL, ...options.hotel });
  const getHotelConfigurationByHotelId = jest.fn().mockResolvedValue(
    options.configuration !== undefined
      ? options.configuration
      : {
          hotel_id: HOTEL_ID,
          twilio_configuration: TWILIO,
          call_forwarding_configuration: {
            ...FORWARDING,
            business_inquiry_sms:
              'businessInquirySms' in options
                ? options.businessInquirySms
                : { enabled: true, to: [STAFF_1, STAFF_2] },
          },
        },
  );
  const sendMessage = options.send ?? jest.fn().mockResolvedValue('SM123');
  const service = new BusinessInquirySmsService(
    { getHotelById } as unknown as HotelService,
    { getHotelConfigurationByHotelId } as unknown as HotelConfigurationService,
    { sendMessage } as unknown as SMSNotificationService,
  );
  return { service, sendMessage };
}

function kpiStats(): string[] {
  return (logKpi as jest.Mock).mock.calls.map(([args]) => args.stat);
}

function loggedText(): string {
  return JSON.stringify([
    (logger.info as jest.Mock).mock.calls,
    (logger.warn as jest.Mock).mock.calls,
    (logger.error as jest.Mock).mock.calls,
  ]);
}

describe('BusinessInquirySmsService.textStaff', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useRealTimers();
  });

  it("texts each staff number from the hotel's SMS number", async () => {
    const { service, sendMessage } = makeService();

    await expect(service.textStaff(HOTEL_ID, DETAILS)).resolves.toBe('sent');

    expect(sendMessage).toHaveBeenCalledTimes(2);
    for (const recipient of [STAFF_1, STAFF_2]) {
      expect(sendMessage).toHaveBeenCalledWith({
        recipient,
        content: {
          message: TEXT,
          from: HOTEL.sms_number,
          twilioConfiguration: TWILIO,
        },
      });
    }
    expect(kpiStats()).toEqual([
      KpiStat.EscalationBusinessInquirySmsSent,
      KpiStat.EscalationBusinessInquirySmsSent,
    ]);
    expect(logKpi).toHaveBeenCalledWith({
      stat: KpiStat.EscalationBusinessInquirySmsSent,
      value: 1,
      contextName: 'BusinessInquirySmsService.textStaff',
      clientId: HOTEL.assistant_phone_number,
    });
  });

  it('texts from DEFAULT_SMS_NUMBER when the hotel uses the default number, even with no SMS number of its own', async () => {
    const { service, sendMessage } = makeService({
      hotel: { sms_number: '' },
      configuration: {
        hotel_id: HOTEL_ID,
        twilio_configuration: TWILIO,
        use_default_sms_number: true,
        call_forwarding_configuration: {
          ...FORWARDING,
          business_inquiry_sms: { enabled: true, to: [STAFF_1] },
        },
      },
    });

    await expect(service.textStaff(HOTEL_ID, DETAILS)).resolves.toBe('sent');

    expect(sendMessage).toHaveBeenCalledWith({
      recipient: STAFF_1,
      content: {
        message: TEXT,
        from: '+15559990000',
        twilioConfiguration: TWILIO,
      },
    });
  });

  it('reads a configuration stored as a JSON string', async () => {
    const { service, sendMessage } = makeService({
      configuration: {
        twilio_configuration: TWILIO,
        call_forwarding_configuration: JSON.stringify({
          ...FORWARDING,
          business_inquiry_sms: { enabled: true, to: [STAFF_1] },
        }),
      },
    });

    await expect(service.textStaff(HOTEL_ID, DETAILS)).resolves.toBe('sent');
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it('works with call forwarding itself switched off', async () => {
    const { service, sendMessage } = makeService({
      configuration: {
        twilio_configuration: TWILIO,
        call_forwarding_configuration: {
          business_inquiry_sms: { enabled: true, to: [STAFF_1] },
        },
      },
    });

    await expect(service.textStaff(HOTEL_ID, DETAILS)).resolves.toBe('sent');
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['no hotel configuration', { configuration: null }],
    [
      'no call forwarding configuration',
      { configuration: { twilio_configuration: TWILIO } },
    ],
    ['no business_inquiry_sms', { businessInquirySms: undefined }],
    ['business_inquiry_sms null', { businessInquirySms: null }],
    [
      'business_inquiry_sms disabled',
      { businessInquirySms: { enabled: false, to: [STAFF_1] } },
    ],
    [
      'enabled written as a string',
      { businessInquirySms: { enabled: 'true', to: [STAFF_1] } },
    ],
  ])('texts no one with %s', async (_label, options) => {
    const { service, sendMessage } = makeService(options);

    await expect(service.textStaff(HOTEL_ID, DETAILS)).resolves.toBe(
      'not_enabled',
    );
    expect(sendMessage).not.toHaveBeenCalled();
    expect(logKpi).not.toHaveBeenCalled();
  });

  it("skips numbers that aren't E.164, repeats, and the hotel's own numbers", async () => {
    const { service, sendMessage } = makeService({
      businessInquirySms: {
        enabled: true,
        to: [
          STAFF_1,
          ` ${STAFF_1} `,
          '828-555-0123',
          42,
          HOTEL.sms_number,
          '+15550001111',
        ],
      },
    });

    await expect(service.textStaff(HOTEL_ID, DETAILS)).resolves.toBe('sent');
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage.mock.calls[0][0].recipient).toBe(STAFF_1);
  });

  it('reports not_sent when no configured number can be texted', async () => {
    const { service, sendMessage } = makeService({
      businessInquirySms: { enabled: true, to: ['not a number'] },
    });

    await expect(service.textStaff(HOTEL_ID, DETAILS)).resolves.toBe(
      'not_sent',
    );
    expect(sendMessage).not.toHaveBeenCalled();
    expect(kpiStats()).toEqual([KpiStat.EscalationBusinessInquirySmsFailed]);
  });

  it.each([
    ['no SMS number', { hotel: { sms_number: null } }],
    [
      'no Twilio configuration',
      {
        configuration: {
          call_forwarding_configuration: {
            business_inquiry_sms: { enabled: true, to: [STAFF_1, STAFF_2] },
          },
        },
      },
    ],
  ])('texts no one when the hotel has %s', async (_label, options) => {
    const { service, sendMessage } = makeService(options);

    await expect(service.textStaff(HOTEL_ID, DETAILS)).resolves.toBe(
      'not_sent',
    );
    expect(sendMessage).not.toHaveBeenCalled();
    expect(kpiStats()).toEqual([
      KpiStat.EscalationBusinessInquirySmsFailed,
      KpiStat.EscalationBusinessInquirySmsFailed,
    ]);
  });

  it('still texts the other numbers when Twilio refuses one, without logging the number', async () => {
    const refused = new TwilioError(
      `Failed to send SMS/MMS: The 'To' number ${STAFF_1} is not a valid phone number.`,
    );
    // BaseError logs its own message when it is built; only this service's logs count here.
    (logger.error as jest.Mock).mockClear();
    const send = jest
      .fn()
      .mockRejectedValueOnce(refused)
      .mockResolvedValueOnce('SM456');
    const { service, sendMessage } = makeService({ send });

    await expect(service.textStaff(HOTEL_ID, DETAILS)).resolves.toBe(
      'partially_sent',
    );
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(kpiStats().sort()).toEqual(
      [
        KpiStat.EscalationBusinessInquirySmsFailed,
        KpiStat.EscalationBusinessInquirySmsSent,
      ].sort(),
    );
    expect(loggedText()).not.toContain('0104444');
  });

  it('reports not_sent when Twilio refuses every number', async () => {
    const { service } = makeService({
      send: jest.fn().mockRejectedValue(new TwilioError('Twilio is down')),
    });

    await expect(service.textStaff(HOTEL_ID, DETAILS)).resolves.toBe(
      'not_sent',
    );
    expect(kpiStats()).toEqual([
      KpiStat.EscalationBusinessInquirySmsFailed,
      KpiStat.EscalationBusinessInquirySmsFailed,
    ]);
  });

  it(`gives up on Twilio after ${BUSINESS_INQUIRY_SMS_TIMEOUT_MS} ms`, async () => {
    jest.useFakeTimers();
    const { service } = makeService({
      businessInquirySms: { enabled: true, to: [STAFF_1] },
      send: jest.fn().mockReturnValue(new Promise(() => undefined)),
    });

    const result = service.textStaff(HOTEL_ID, DETAILS);
    await jest.advanceTimersByTimeAsync(BUSINESS_INQUIRY_SMS_TIMEOUT_MS);

    await expect(result).resolves.toBe('not_sent');
    expect(kpiStats()).toEqual([KpiStat.EscalationBusinessInquirySmsFailed]);
  });

  it('never throws when the hotel cannot be loaded', async () => {
    const { service, sendMessage } = makeService({
      getHotelById: jest.fn().mockRejectedValue(new Error('db down')),
    });

    await expect(service.textStaff(HOTEL_ID, DETAILS)).resolves.toBe(
      'not_sent',
    );
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('texts no one without a hotel id', async () => {
    const { service, sendMessage } = makeService();

    await expect(service.textStaff(undefined, DETAILS)).resolves.toBe(
      'not_sent',
    );
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('logs no phone number or what the caller said', async () => {
    const { service } = makeService();

    await service.textStaff(HOTEL_ID, DETAILS);

    const logged = loggedText();
    for (const secret of [
      STAFF_1,
      STAFF_2,
      DETAILS.callbackNumber,
      DETAILS.callerName,
      DETAILS.company,
      DETAILS.reason,
    ]) {
      expect(logged).not.toContain(secret);
    }
  });
});
