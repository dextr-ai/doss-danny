/* global beforeEach, describe, expect, it, jest */
import { TwilioError } from '@/errors/TwilioError';
import { SMSNotificationService } from '@/services/notification/smsNotificationService';
import logger from '@/utils/logger';

const create = jest.fn();
jest.mock('twilio', () => ({
  __esModule: true,
  default: jest.fn(() => ({ messages: { create } })),
}));

jest.mock('@/utils/logger', () => ({
  __esModule: true,
  default: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

const PAYLOAD = {
  recipient: '+18285550100',
  content: {
    message: 'Hello',
    from: '+18284922299',
    twilioConfiguration: {
      twilioAccountSid: 'AC123',
      twilioAuthToken: 'token',
    },
  },
};

describe('SMSNotificationService.sendMessage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns the message SID and logs only the last 4 digits', async () => {
    create.mockResolvedValue({ sid: 'SM123' });

    await expect(
      new SMSNotificationService().sendMessage(PAYLOAD),
    ).resolves.toBe('SM123');

    const logged = JSON.stringify(jest.mocked(logger.info).mock.calls);
    expect(logged).toContain('...0100');
    expect(logged).not.toContain('8285550100');
  });

  it("never logs the number when Twilio's error quotes it", async () => {
    create.mockRejectedValue(
      new Error("The 'To' number +18285550100 is not a valid phone number."),
    );

    const thrown = await new SMSNotificationService()
      .sendMessage(PAYLOAD)
      .catch((e: unknown) => e);
    expect(thrown).toBeInstanceOf(TwilioError);
    expect((thrown as TwilioError).message).not.toContain('8285550100');

    const logged = JSON.stringify(jest.mocked(logger.error).mock.calls);
    expect(logged).toContain('...0100');
    expect(logged).toContain('not a valid phone number');
    expect(logged).not.toContain('8285550100');
  });
});
