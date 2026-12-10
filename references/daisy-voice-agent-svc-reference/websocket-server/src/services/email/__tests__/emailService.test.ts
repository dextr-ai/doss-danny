/* global beforeEach, describe, expect, it, jest */
import { EmailService } from '@/services/email/emailService';
import logger from '@/utils/logger';
import { SESClient, SendEmailCommand } from '@aws-sdk/client-ses';

jest.mock('@/utils/logger', () => ({
  __esModule: true,
  default: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

describe('EmailService.sendEmail', () => {
  let send: jest.SpyInstance;
  let service: EmailService;

  beforeEach(() => {
    jest.clearAllMocks();
    send = jest
      .spyOn(SESClient.prototype, 'send')
      .mockResolvedValue({ MessageId: 'ses-1' } as never);
    service = new EmailService();
  });

  function sent(): SendEmailCommand['input'] {
    return (send.mock.calls[0][0] as SendEmailCommand).input;
  }

  it('sends HTML only, from the bare sender address, as before', async () => {
    await expect(
      service.sendEmail({
        to: 'guest@example.org',
        subject: 'Hello',
        htmlBody: '<p>Hi</p>',
      }),
    ).resolves.toBe('ses-1');

    expect(sent().Source).toBe(process.env.SES_FROM_EMAIL);
    expect(sent().Message?.Body).toEqual({
      Html: { Data: '<p>Hi</p>', Charset: 'UTF-8' },
    });
  });

  it("adds a plain-text part and the sender's name", async () => {
    await service.sendEmail({
      to: 'guest@example.org',
      subject: 'Hello',
      htmlBody: '<p>Hi</p>',
      textBody: 'Hi',
      fromName: 'The "1850" Hotel\r\nBcc: x@y.z',
    });

    expect(sent().Source).toBe(
      `"The 1850 Hotel Bcc: x@y.z" <${process.env.SES_FROM_EMAIL}>`,
    );
    expect(sent().Message?.Body?.Text).toEqual({
      Data: 'Hi',
      Charset: 'UTF-8',
    });
  });

  it('MIME-encodes a sender name that is not plain ASCII', async () => {
    await service.sendEmail({
      to: 'guest@example.org',
      subject: 'Hello',
      htmlBody: '<p>Hi</p>',
      fromName: 'Hôtel Café',
    });

    expect(sent().Source).toBe(
      `=?UTF-8?B?${Buffer.from('Hôtel Café').toString('base64')}?= <${process.env.SES_FROM_EMAIL}>`,
    );
  });

  it('never logs the subject, which can name the guest', async () => {
    await service.sendEmail({
      to: 'frontdesk@example.org',
      subject: 'Booking for Jane Guest',
      htmlBody: '<p>Hi</p>',
    });
    send.mockRejectedValue(new Error('SES down'));
    await expect(
      service.sendEmail({
        to: 'frontdesk@example.org',
        subject: 'Booking for Jane Guest',
        htmlBody: '<p>Hi</p>',
      }),
    ).rejects.toThrow('SES down');

    const logged = JSON.stringify([
      (logger.info as jest.Mock).mock.calls,
      (logger.error as jest.Mock).mock.calls,
    ]);
    expect(logged).not.toContain('Jane Guest');
  });

  it('never logs or throws the full address SES quotes back', async () => {
    send.mockRejectedValue(
      new Error(
        'Email address is not verified. The following identities failed the check: laura@laura2.com',
      ),
    );

    await expect(
      service.sendEmail({
        to: 'laura@laura2.com',
        subject: 'Hello',
        htmlBody: '<p>Hi</p>',
      }),
    ).rejects.toThrow('failed the check: l•••@laura2.com');
    const logged = JSON.stringify((logger.error as jest.Mock).mock.calls);
    expect(logged).not.toContain('laura@laura2.com');
    expect(logged).toContain('l•••@laura2.com');
  });
});
