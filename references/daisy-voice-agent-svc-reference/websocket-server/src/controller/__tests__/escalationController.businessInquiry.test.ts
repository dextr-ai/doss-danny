/* global beforeEach, describe, expect, it, jest */
import { EscalationController } from '@/controller/escalationController';
import { CustomRequest } from '@/customheaderTypes/express';
import { EscalationStatus } from '@/dtos/enum/EscalationStatus';
import { SessionType } from '@/dtos/enum/SessionType';
import { TwilioError } from '@/errors/TwilioError';
import { Escalation } from '@/models/Escalations';
import { EscalationRepository } from '@/repositories/EscalationRepository';
import { BusinessInquirySmsService } from '@/services/escalation/businessInquirySmsService';
import { EscalationService } from '@/services/escalation/escalationService';
import { HotelService } from '@/services/hotel/hotelService';
import { HotelConfigurationService } from '@/services/hotelConfiguration/hotelConfigurationService';
import { SMSNotificationService } from '@/services/notification/smsNotificationService';
import { Country } from '@/types/enums';
import { UNKNOWN_CALLER_NAME } from '@/validators/escalationSchema';
import { Response } from 'express';

jest.mock('@/utils/kpiLogger', () => {
  const actual = jest.requireActual('@/utils/kpiLogger');
  return { ...actual, logKpi: jest.fn() };
});

const HOTEL = {
  id: 'hotel-1',
  name: 'The 1850 Hotel',
  country: Country.US,
  sms_number: '+15550009999',
  assistant_phone_number: '15550001111',
  internal_phone_number: '+15550002222',
  telegram_check_in_group_id: '-100123',
};
const TWILIO = { twilioAccountSid: 'AC123', twilioAuthToken: 'token' };
const STAFF = '+15550104444';
/** The caller number as validatePhoneNumber stores it: digits only. */
const CALLER = '15550103333';

function createHarness(
  options: {
    businessInquirySms?: unknown;
    sendSms?: jest.Mock;
    chatSend?: jest.Mock;
    hotel?: Record<string, unknown>;
  } = {},
) {
  const hotel = { ...HOTEL, ...options.hotel };
  const hotelService = {
    getHotelByAssistantPhoneNumber: jest.fn().mockResolvedValue(hotel),
    getHotelById: jest.fn().mockResolvedValue(hotel),
  } as unknown as HotelService;
  const hotelConfigurationService = {
    getHotelConfigurationByHotelId: jest.fn().mockResolvedValue({
      hotel_id: HOTEL.id,
      twilio_configuration: TWILIO,
      call_forwarding_configuration: {
        enabled: true,
        default_phone_number: '+15550106666',
        rules: [],
        business_inquiry_sms:
          'businessInquirySms' in options
            ? options.businessInquirySms
            : { enabled: true, to: [STAFF] },
      },
    }),
  } as unknown as HotelConfigurationService;
  const escalationRepository = {
    create: jest
      .fn()
      .mockImplementation(
        async (row) => ({ id: 'esc-1', ...row }) as Escalation,
      ),
    update: jest.fn().mockResolvedValue(undefined),
  };
  const chatService = {
    sendMessage: options.chatSend ?? jest.fn().mockResolvedValue('1700000'),
  };
  const sendSms = options.sendSms ?? jest.fn().mockResolvedValue('SM123');
  const escalationService = new EscalationService(
    escalationRepository as unknown as EscalationRepository,
    hotelService,
    { getChatService: jest.fn().mockReturnValue(chatService) },
    {} as SMSNotificationService,
    hotelConfigurationService,
  );
  const controller = new EscalationController(
    escalationService,
    new BusinessInquirySmsService(hotelService, hotelConfigurationService, {
      sendMessage: sendSms,
    } as unknown as SMSNotificationService),
  );
  return { controller, escalationRepository, chatService, sendSms };
}

function createResponse() {
  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  return { res: { status } as unknown as Response, status, json };
}

function buildRequest(
  body: Record<string, unknown>,
  sessionType: string = SessionType.CALL,
  phoneNumber = CALLER,
) {
  return {
    body,
    phoneNumber,
    assistantPhoneNumber: HOTEL.assistant_phone_number,
    sessionId: 'session-1',
    sessionType,
    hotelId: HOTEL.id,
  } as unknown as CustomRequest;
}

const BODY = {
  full_name: 'Pat Vendor',
  company: 'Blue Ridge Linens',
  callback_number: '+15550107777',
  reason: 'wants to offer a linen service',
};

describe('EscalationController.createBusinessInquiry', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('saves and posts the escalation like a message, and texts the staff number', async () => {
    const { controller, escalationRepository, chatService, sendSms } =
      createHarness();
    const { res, status, json } = createResponse();

    await controller.createBusinessInquiry(buildRequest(BODY), res);

    const message =
      'BUSINESS INQUIRY: wants to offer a linen service\nCompany: Blue Ridge Linens\nCallback: +15550107777';
    expect(escalationRepository.create).toHaveBeenCalledWith({
      phone_number: CALLER,
      full_name: 'Pat Vendor',
      message,
      session_id: 'session-1',
      status: EscalationStatus.OPEN,
      hotel_id: HOTEL.id,
    });
    expect(chatService.sendMessage).toHaveBeenCalledWith({
      recipient: HOTEL.telegram_check_in_group_id,
      content: {
        message: `New Escalation Received:\n${message}\nCustomer Name: Pat Vendor\n📞 Customer Phone: ${CALLER}`,
        parseMode: 'HTML',
      },
    });
    expect(sendSms).toHaveBeenCalledTimes(1);
    expect(sendSms).toHaveBeenCalledWith({
      recipient: STAFF,
      content: {
        message:
          'Business inquiry (The 1850 Hotel): Pat Vendor, Blue Ridge Linens, +15550107777, wants to offer a linen service',
        from: HOTEL.sms_number,
        twilioConfiguration: TWILIO,
      },
    });
    expect(status).toHaveBeenCalledWith(201);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'esc-1', business_inquiry_sms: 'sent' }),
    );
  });

  it('creates the escalation and texts no one when the hotel has it off', async () => {
    const { controller, escalationRepository, chatService, sendSms } =
      createHarness({ businessInquirySms: { enabled: false, to: [STAFF] } });
    const { res, status, json } = createResponse();

    await controller.createBusinessInquiry(buildRequest(BODY), res);

    expect(escalationRepository.create).toHaveBeenCalledTimes(1);
    expect(chatService.sendMessage).toHaveBeenCalledTimes(1);
    expect(sendSms).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(201);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({ business_inquiry_sms: 'not_enabled' }),
    );
  });

  it('still answers 201 with the escalation when Twilio refuses the text', async () => {
    const { controller, escalationRepository, chatService } = createHarness({
      sendSms: jest.fn().mockRejectedValue(new TwilioError('Twilio is down')),
    });
    const { res, status, json } = createResponse();

    await controller.createBusinessInquiry(buildRequest(BODY), res);

    expect(escalationRepository.create).toHaveBeenCalledTimes(1);
    expect(chatService.sendMessage).toHaveBeenCalledTimes(1);
    expect(status).toHaveBeenCalledWith(201);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'esc-1',
        business_inquiry_sms: 'not_sent',
      }),
    );
  });

  it("still texts staff when the hotel's chat can't be reached, and answers like a message would", async () => {
    const { controller, escalationRepository, sendSms } = createHarness({
      chatSend: jest.fn().mockRejectedValue(new Error('Telegram is down')),
    });
    const inquiry = createResponse();
    const message = createResponse();

    await controller.createBusinessInquiry(buildRequest(BODY), inquiry.res);
    await controller.createEscalation(
      buildRequest({ message: 'Call me back', full_name: 'Pat Vendor' }),
      message.res,
    );

    expect(escalationRepository.create).toHaveBeenCalledTimes(2);
    expect(sendSms).toHaveBeenCalledTimes(1);
    expect(message.status).not.toHaveBeenCalledWith(201);
    expect(inquiry.status.mock.calls).toEqual(message.status.mock.calls);
  });

  it("uses the caller's own number as the callback when they gave none", async () => {
    const { controller, escalationRepository, sendSms } = createHarness();
    const { res } = createResponse();

    await controller.createBusinessInquiry(
      buildRequest({ full_name: 'Pat Vendor', reason: 'magazine advertising' }),
      res,
    );

    expect(escalationRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          'BUSINESS INQUIRY: magazine advertising\nCallback: +15550103333',
      }),
    );
    expect(sendSms.mock.calls[0][0].content.message).toBe(
      'Business inquiry (The 1850 Hotel): Pat Vendor, +15550103333, magazine advertising',
    );
  });

  it.each([
    ['a web chat', SessionType.CHAT, 'f3b1c2d4-chat-session'],
    ['a hidden caller ID', SessionType.CALL, '266696687'],
  ])(
    'gives no callback number from %s',
    async (_label, sessionType, phoneNumber) => {
      const { controller, sendSms } = createHarness();
      const { res } = createResponse();

      await controller.createBusinessInquiry(
        buildRequest(
          { full_name: 'Pat Vendor', reason: 'magazine advertising' },
          sessionType,
          phoneNumber,
        ),
        res,
      );

      expect(sendSms.mock.calls[0][0].content.message).toBe(
        'Business inquiry (The 1850 Hotel): Pat Vendor, magazine advertising',
      );
    },
  );

  it('takes the inquiry without a name, as "Unknown caller"', async () => {
    const { controller, escalationRepository } = createHarness();
    const { res, status } = createResponse();

    await controller.createBusinessInquiry(
      buildRequest({ full_name: '  ', reason: 'sponsorship' }),
      res,
    );

    expect(status).toHaveBeenCalledWith(201);
    expect(escalationRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({ full_name: UNKNOWN_CALLER_NAME }),
    );
  });

  it.each([
    ['missing', {}, 'reason is required'],
    ['blank', { reason: '   ' }, 'reason cannot be empty'],
  ])(
    'answers 400 and does nothing when the reason is %s',
    async (_label, body, detail) => {
      const { controller, escalationRepository, sendSms } = createHarness();
      const { res, status, json } = createResponse();

      await controller.createBusinessInquiry(
        buildRequest({ full_name: 'Pat Vendor', ...body }),
        res,
      );

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({
        error: 'Validation failed',
        details: [detail],
      });
      expect(escalationRepository.create).not.toHaveBeenCalled();
      expect(sendSms).not.toHaveBeenCalled();
    },
  );
});
