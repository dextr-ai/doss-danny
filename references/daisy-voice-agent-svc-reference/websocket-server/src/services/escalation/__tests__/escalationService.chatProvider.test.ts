import { SessionType } from '@/dtos/enum/SessionType';
import { Escalation } from '@/models/Escalations';
import { Hotel } from '@/models/Hotel';
import { EscalationRepository } from '@/repositories/EscalationRepository';
import { EscalationService } from '@/services/escalation/escalationService';
import { HotelService } from '@/services/hotel/hotelService';
import { HotelConfigurationService } from '@/services/hotelConfiguration/hotelConfigurationService';
import {
  ChatNotificationType,
  NotificationType,
} from '@/services/notification/notificationType';
import { SMSNotificationService } from '@/services/notification/smsNotificationService';

const INPUT = {
  message: 'Needs a towel',
  full_name: 'Jane Guest',
  phone_number: '+14155550100',
} as Parameters<EscalationService['handleEscalation']>[0];

function createHarness(
  hotel: Partial<Hotel>,
  hotelConfiguration: unknown = null,
) {
  const storedHotel = { id: 'hotel-1', ...hotel };
  const escalationRepository = {
    create: jest.fn().mockResolvedValue({ id: 'esc-1' } as Escalation),
    update: jest.fn().mockResolvedValue(undefined),
    findNeedingReminder: jest.fn().mockResolvedValue([]),
  };
  const chatService = { sendMessage: jest.fn().mockResolvedValue('1700000') };
  const notificationFactory = {
    getChatService: jest.fn().mockReturnValue(chatService),
  };
  const service = new EscalationService(
    escalationRepository as unknown as EscalationRepository,
    {
      getHotelByAssistantPhoneNumber: jest.fn().mockResolvedValue(storedHotel),
      getHotels: jest.fn().mockResolvedValue([storedHotel]),
    } as unknown as HotelService,
    notificationFactory,
    {} as SMSNotificationService,
    {
      getHotelConfigurationByHotelId: jest
        .fn()
        .mockResolvedValue(hotelConfiguration),
    } as unknown as HotelConfigurationService,
  );
  return { service, escalationRepository, chatService, notificationFactory };
}

describe('EscalationService.handleEscalation chat provider', () => {
  it('sends through the provider of the hotel and stores the message id as a string', async () => {
    const { service, escalationRepository, chatService, notificationFactory } =
      createHarness({
        notification_type: NotificationType.TEAMS,
        telegram_check_in_group_id: '19:abc@thread.tacv2',
      });

    await service.handleEscalation(INPUT, '+15550001111');

    expect(notificationFactory.getChatService).toHaveBeenCalledWith(
      NotificationType.TEAMS,
    );
    expect(chatService.sendMessage).toHaveBeenCalledWith({
      recipient: '19:abc@thread.tacv2',
      content: {
        message: expect.stringContaining('Customer Phone: +14155550100'),
        parseMode: 'HTML',
      },
    });
    expect(escalationRepository.update).toHaveBeenCalledWith('esc-1', {
      external_message_id: '1700000',
    });
  });

  it('defaults to Telegram for hotels without a notification type', async () => {
    const { service, notificationFactory } = createHarness({
      telegram_check_in_group_id: '-100123',
    });

    await service.handleEscalation(INPUT, '+15550001111');

    expect(notificationFactory.getChatService).toHaveBeenCalledWith(undefined);
  });

  it.each<[ChatNotificationType, boolean]>([
    [NotificationType.EMAIL, false],
    [NotificationType.SLACK, true],
  ])(
    'for a %s hotel, shows the reply hint on an email escalation: %s',
    async (notificationType, hasHint) => {
      const { service, chatService } = createHarness({
        notification_type: notificationType,
        telegram_check_in_group_id: 'frontdesk@hotel.test',
      });

      await service.handleEscalation(INPUT, '+15550001111', SessionType.EMAIL);

      const [{ content }] = chatService.sendMessage.mock.calls[0];
      expect(content.message).toMatch(/^📧 New Email Escalation:/);
      expect(content.message.includes('Reply to this message')).toBe(hasHint);
    },
  );

  it('fails the escalation when the hotel has no chat id', async () => {
    const { service, chatService } = createHarness({
      notification_type: NotificationType.TEAMS,
    });

    await expect(
      service.handleEscalation(INPUT, '+15550001111'),
    ).rejects.toThrow(/does not have a teams chat ID/);
    expect(chatService.sendMessage).not.toHaveBeenCalled();
  });
});

describe('EscalationService.sendReminders chat provider', () => {
  it('skips email hotels, whose staff cannot react to close an escalation', async () => {
    const { service, escalationRepository } = createHarness(
      {
        name: 'Inbox Inn',
        notification_type: NotificationType.EMAIL,
        telegram_check_in_group_id: 'frontdesk@inbox.test',
      },
      { escalation_report_configuration: { reminder_delay_minutes: 30 } },
    );

    await expect(service.sendReminders()).resolves.toEqual([
      {
        hotel_id: 'hotel-1',
        hotel_name: 'Inbox Inn',
        status: 'skipped',
        detail: 'email provider',
      },
    ]);
    expect(escalationRepository.findNeedingReminder).not.toHaveBeenCalled();
  });
});
