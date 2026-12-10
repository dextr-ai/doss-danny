import { SessionType } from '@/dtos/enum/SessionType';
import { Escalation } from '@/models/Escalations';
import { EscalationRepository } from '@/repositories/EscalationRepository';
import { SessionRepository } from '@/repositories/SessionRepository';
import { EscalationService } from '@/services/escalation/escalationService';
import { HotelService } from '@/services/hotel/hotelService';
import { HotelConfigurationService } from '@/services/hotelConfiguration/hotelConfigurationService';
import { SMSNotificationService } from '@/services/notification/smsNotificationService';

const INPUT = {
  message: 'Guest wants a refund outside the policy.',
  full_name: 'Jane Guest',
  phone_number: '8fd44970-c490-564b-8830-27467b44bb1e',
} as Parameters<EscalationService['handleEscalation']>[0];

function createHarness(sessionTypes: Record<string, SessionType> = {}) {
  const escalationRepository = {
    create: jest.fn().mockResolvedValue({ id: 'esc-1' } as Escalation),
    update: jest.fn().mockResolvedValue(undefined),
  };
  const chatService = { sendMessage: jest.fn().mockResolvedValue('1700000') };
  const sessionRepository = {
    findSessionById: jest
      .fn()
      .mockImplementation(async (id: string) =>
        sessionTypes[id] ? { id, session_type: sessionTypes[id] } : null,
      ),
  };
  const service = new EscalationService(
    escalationRepository as unknown as EscalationRepository,
    {
      getHotelByAssistantPhoneNumber: jest.fn().mockResolvedValue({
        id: 'hotel-1',
        name: 'Test Hotel',
        telegram_check_in_group_id: '-100123',
      }),
    } as unknown as HotelService,
    { getChatService: jest.fn().mockReturnValue(chatService) },
    {} as SMSNotificationService,
    {} as HotelConfigurationService,
    sessionRepository as unknown as Pick<SessionRepository, 'findSessionById'>,
  );
  return { service, chatService, sessionRepository };
}

describe('EscalationService email escalations', () => {
  it('posts an email escalation as an email, without a phone line, and says how to answer', async () => {
    const { service, chatService } = createHarness();

    await service.handleEscalation(INPUT, '+15550001111', SessionType.EMAIL);

    expect(chatService.sendMessage).toHaveBeenCalledWith({
      recipient: '-100123',
      content: {
        message:
          '📧 New Email Escalation:\nGuest wants a refund outside the policy.\nCustomer Name: Jane Guest\n↩️ Reply to this message to answer the guest by email.',
        parseMode: 'HTML',
      },
    });
  });

  it.each([[undefined], [SessionType.SMS], [SessionType.CALL]])(
    'keeps the phone-based post for a %s escalation',
    async (sessionType) => {
      const { service, chatService } = createHarness();

      await service.handleEscalation(INPUT, '+15550001111', sessionType);

      const [{ content }] = chatService.sendMessage.mock.calls[0] as [
        { content: { message: string } },
      ];
      expect(content.message).toBe(
        'New Escalation Received:\nGuest wants a refund outside the policy.\nCustomer Name: Jane Guest\n📞 Customer Phone: 8fd44970-c490-564b-8830-27467b44bb1e',
      );
    },
  );

  describe('daily report', () => {
    const asEscalation = (id: string, sessionId: string, phone: string) =>
      ({
        id,
        session_id: sessionId,
        full_name: 'Jane Guest',
        phone_number: phone,
        message: 'Needs help',
        created_at: new Date(Date.now() - 30 * 60 * 1000),
      }) as Escalation;

    it('names the channel instead of showing the email conversation id', async () => {
      const { service, sessionRepository } = createHarness({
        'session-email': SessionType.EMAIL,
        'session-sms': SessionType.SMS,
      });
      const escalations = [
        asEscalation('e1', 'session-email', 'conv-uuid'),
        asEscalation('e2', 'session-sms', '+14155550100'),
        asEscalation('e3', 'session-email', 'conv-uuid-2'),
      ];
      const internals = service as unknown as {
        findEmailEscalationIds: (e: Escalation[]) => Promise<Set<string>>;
        formatDailyReport: (
          hotel: { name: string },
          e: Escalation[],
          hours: number,
          emailIds: Set<string>,
        ) => string;
      };

      const emailIds = await internals.findEmailEscalationIds(escalations);
      const report = internals.formatDailyReport(
        { name: 'Test Hotel' },
        escalations,
        24,
        emailIds,
      );

      expect([...emailIds]).toEqual(['e1', 'e3']);
      expect(sessionRepository.findSessionById).toHaveBeenCalledTimes(2);
      expect(report).toContain('1. Jane Guest — 📧 Email — 30m ago');
      expect(report).toContain('2. Jane Guest — +14155550100 — 30m ago');
      expect(report).not.toContain('conv-uuid');
    });
  });
});
