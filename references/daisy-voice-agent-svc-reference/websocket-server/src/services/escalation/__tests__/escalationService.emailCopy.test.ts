/* global describe, expect, it, jest, setImmediate */
import { SessionType } from '@/dtos/enum/SessionType';
import { Escalation } from '@/models/Escalations';
import { EscalationRepository } from '@/repositories/EscalationRepository';
import { SessionRepository } from '@/repositories/SessionRepository';
import { EscalationService } from '@/services/escalation/escalationService';
import { HotelService } from '@/services/hotel/hotelService';
import { HotelConfigurationService } from '@/services/hotelConfiguration/hotelConfigurationService';
import { NotificationType } from '@/services/notification/notificationType';
import { SMSNotificationService } from '@/services/notification/smsNotificationService';

const INPUT = {
  message: 'Needs a towel',
  full_name: 'Jane Guest',
  phone_number: '+14155550100',
} as Parameters<EscalationService['handleEscalation']>[0];

const flushPromises = () => new Promise((resolve) => setImmediate(resolve));

function createHarness(
  messageEmailCopy: unknown,
  sendTemplatedEmail = jest.fn().mockResolvedValue('ses-1'),
  notificationType?: NotificationType,
) {
  const chatService = { sendMessage: jest.fn().mockResolvedValue('1700000') };
  const service = new EscalationService(
    {
      create: jest.fn().mockResolvedValue({ id: 'esc-1' } as Escalation),
      update: jest.fn().mockResolvedValue(undefined),
    } as unknown as EscalationRepository,
    {
      getHotelByAssistantPhoneNumber: jest.fn().mockResolvedValue({
        id: 'hotel-1',
        name: 'Waves Motel',
        timezone: 'Pacific/Auckland',
        assistant_phone_number: '+6498855875',
        telegram_check_in_group_id: '-100123',
        notification_type: notificationType,
      }),
    } as unknown as HotelService,
    { getChatService: jest.fn().mockReturnValue(chatService) },
    {} as SMSNotificationService,
    {
      getHotelConfigurationByHotelId: jest
        .fn()
        .mockResolvedValue({ message_email_copy: messageEmailCopy }),
    } as unknown as HotelConfigurationService,
    {} as Pick<SessionRepository, 'findSessionById'>,
    { sendTemplatedEmail },
  );
  return { service, chatService, sendTemplatedEmail };
}

describe('EscalationService.handleEscalation email copy', () => {
  it('emails the copy when the hotel turned it on', async () => {
    const { service, chatService, sendTemplatedEmail } = createHarness({
      enabled: true,
      recipient_email: 'info@example.com',
    });

    await service.handleEscalation(INPUT, '+6498855875', SessionType.CALL);
    await flushPromises();

    expect(chatService.sendMessage).toHaveBeenCalledTimes(1);
    expect(sendTemplatedEmail).toHaveBeenCalledTimes(1);
    expect(sendTemplatedEmail.mock.calls[0][0]).toMatchObject({
      to: 'info@example.com',
      subject: 'New guest message for Waves Motel: Jane Guest',
    });
  });

  it('sends no copy when the hotel chat is email: the alert is already in its inbox', async () => {
    const { service, chatService, sendTemplatedEmail } = createHarness(
      { enabled: true, recipient_email: 'info@example.com' },
      undefined,
      NotificationType.EMAIL,
    );

    await service.handleEscalation(INPUT, '+6498855875', SessionType.CALL);
    await flushPromises();

    expect(chatService.sendMessage).toHaveBeenCalledTimes(1);
    expect(sendTemplatedEmail).not.toHaveBeenCalled();
  });

  it('sends nothing by email for a hotel without the setting', async () => {
    const { service, chatService, sendTemplatedEmail } = createHarness(null);

    await service.handleEscalation(INPUT, '+6498855875', SessionType.CALL);
    await flushPromises();

    expect(chatService.sendMessage).toHaveBeenCalledTimes(1);
    expect(sendTemplatedEmail).not.toHaveBeenCalled();
  });

  it('still takes the message when the email fails', async () => {
    const { service, chatService } = createHarness(
      { enabled: true, recipient_email: 'info@example.com' },
      jest.fn().mockRejectedValue(new Error('SES down')),
    );

    await expect(
      service.handleEscalation(INPUT, '+6498855875', SessionType.SMS),
    ).resolves.toEqual({ id: 'esc-1' });
    await flushPromises();

    expect(chatService.sendMessage).toHaveBeenCalledTimes(1);
  });
});
