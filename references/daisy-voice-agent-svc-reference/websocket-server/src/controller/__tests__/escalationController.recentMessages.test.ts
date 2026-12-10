/* global beforeEach, describe, expect, it, jest */
import { EscalationController } from '@/controller/escalationController';
import { CustomRequest } from '@/customheaderTypes/express';
import { SessionType } from '@/dtos/enum/SessionType';
import { BusinessInquirySmsService } from '@/services/escalation/businessInquirySmsService';
import { EscalationService } from '@/services/escalation/escalationService';
import { Response } from 'express';

jest.mock('@/utils/logger', () => ({
  __esModule: true,
  default: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

const HOTEL_ID = 'hotel-1';
const SESSION_ID = 'session-1';
/** The caller number as validatePhoneNumber stores it: digits only. */
const CALLER = '18285550123';
const RESULT = {
  has_recent_messages: true,
  messages: [
    {
      created_at_local: 'Nov 9, 3:12 PM',
      days_ago: 1,
      summary: 'Wants a refund for the deposit',
      status: 'OPEN',
    },
  ],
};

describe('EscalationController.getRecentMessages', () => {
  let getRecentMessagesForCaller: jest.Mock;
  let controller: EscalationController;
  let json: jest.Mock;
  let status: jest.Mock;
  let res: Response;

  beforeEach(() => {
    getRecentMessagesForCaller = jest.fn().mockResolvedValue(RESULT);
    controller = new EscalationController(
      { getRecentMessagesForCaller } as unknown as EscalationService,
      {} as BusinessInquirySmsService,
    );
    json = jest.fn();
    status = jest.fn().mockReturnValue({ json });
    res = { status } as unknown as Response;
  });

  function request(
    overrides: Partial<Record<keyof CustomRequest, unknown>> = {},
  ): CustomRequest {
    return {
      body: { session_type: SessionType.CALL },
      phoneNumber: CALLER,
      sessionId: SESSION_ID,
      sessionType: SessionType.CALL,
      hotelId: HOTEL_ID,
      ...overrides,
    } as unknown as CustomRequest;
  }

  it.each([SessionType.CALL, SessionType.SMS])(
    "looks up a %s caller's own messages at this hotel, leaving out this session",
    async (sessionType) => {
      await controller.getRecentMessages(request({ sessionType }), res);

      expect(getRecentMessagesForCaller).toHaveBeenCalledWith(
        HOTEL_ID,
        CALLER,
        SESSION_ID,
      );
      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith(RESULT);
    },
  );

  it.each([
    ['a web chat', { sessionType: SessionType.CHAT, phoneNumber: 'chat-abc' }],
    ['an email thread', { sessionType: SessionType.EMAIL, phoneNumber: 'x' }],
    ["a hidden caller ID's stand-in", { phoneNumber: '266696687' }],
    ['no caller number', { phoneNumber: undefined }],
  ])(
    'answers caller_id_unavailable for %s, reading nothing',
    async (_, overrides) => {
      await controller.getRecentMessages(request(overrides), res);

      expect(getRecentMessagesForCaller).not.toHaveBeenCalled();
      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith({
        has_recent_messages: false,
        reason: 'caller_id_unavailable',
      });
    },
  );

  it('is a 400 without a hotel', async () => {
    await controller.getRecentMessages(request({ hotelId: undefined }), res);

    expect(getRecentMessagesForCaller).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(400);
  });

  it('is a 500 when the lookup fails', async () => {
    getRecentMessagesForCaller.mockRejectedValue(new Error('db down'));

    await controller.getRecentMessages(request(), res);

    expect(status).toHaveBeenCalledWith(500);
  });
});
