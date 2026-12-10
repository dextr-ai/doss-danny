import { EmailNotificationService } from '@/services/notification/emailNotificationService';
import { KpiStat, logKpi } from '@/utils/kpiLogger';

jest.mock('@/utils/kpiLogger', () => ({
  ...jest.requireActual('@/utils/kpiLogger'),
  logKpi: jest.fn(),
}));

function createService(sendEmail = jest.fn().mockResolvedValue('ses-123')) {
  const hotels = {
    findByTelegramAlertsChannelId: jest
      .fn()
      .mockResolvedValue({ assistant_phone_number: '+15550001111' }),
    findByTelegramCheckInGroupId: jest.fn().mockResolvedValue(null),
    findByTelegramTranscriptGroupId: jest.fn().mockResolvedValue(null),
  };
  const service = new EmailNotificationService({
    emailSender: { sendEmail },
    hotels,
  });
  return { service, sendEmail };
}

describe('EmailNotificationService.sendMessage', () => {
  beforeEach(() => jest.clearAllMocks());

  it('emails the first address, CCs the rest and returns the SES id', async () => {
    const { service, sendEmail } = createService();

    const id = await service.sendMessage({
      recipient: 'frontdesk@hotel.test, gm@hotel.test',
      content: { message: '<b>New booking</b>\nRoom 1', parseMode: 'HTML' },
    });

    expect(id).toBe('ses-123');
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'frontdesk@hotel.test',
        cc: ['gm@hotel.test'],
        subject: 'New booking',
        fromName: 'Dextr AI',
      }),
    );
    expect(logKpi).toHaveBeenCalledWith(
      expect.objectContaining({
        stat: KpiStat.EmailMessageSent,
        clientId: '+15550001111',
      }),
    );
  });

  it('refuses a recipient that is not an email address', async () => {
    const { service, sendEmail } = createService();

    await expect(
      service.sendMessage({
        recipient: '-100123456',
        content: { message: 'hi' },
      }),
    ).rejects.toThrow('Invalid email recipient list');
    expect(sendEmail).not.toHaveBeenCalled();
    expect(logKpi).toHaveBeenCalledWith(
      expect.objectContaining({ stat: KpiStat.EmailMessageSendFailed }),
    );
  });

  it('rethrows an SES failure and counts it', async () => {
    const { service } = createService(
      jest.fn().mockRejectedValue(new Error('SES down')),
    );

    await expect(
      service.sendMessage({
        recipient: 'frontdesk@hotel.test',
        content: { message: 'hi' },
      }),
    ).rejects.toThrow('SES down');
    expect(logKpi).toHaveBeenCalledWith(
      expect.objectContaining({ stat: KpiStat.EmailMessageSendFailed }),
    );
  });

  it('cannot edit or delete a sent email', () => {
    const { service } = createService();

    expect(service.editMessage).toBeUndefined();
    expect(service.deleteMessage).toBeUndefined();
  });
});
