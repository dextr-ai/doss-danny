jest.mock('@/services/notification/telegramNotificationService', () => ({
  TelegramNotificationService: jest.fn().mockImplementation(() => ({
    kind: 'telegram',
  })),
}));
jest.mock('@/services/notification/teamsNotificationService', () => ({
  TeamsNotificationService: jest.fn().mockImplementation(() => ({
    kind: 'teams',
  })),
}));
jest.mock('@/services/notification/slackNotificationService', () => ({
  SlackNotificationService: jest.fn().mockImplementation(() => ({
    kind: 'slack',
  })),
}));

jest.mock('@/services/notification/emailNotificationService', () => ({
  EmailNotificationService: jest.fn().mockImplementation(() => ({
    kind: 'email',
  })),
}));

import { NotificationFactory } from '@/services/notification/notificationFactory';
import { NotificationType } from '@/services/notification/notificationType';
import { SlackNotificationService } from '@/services/notification/slackNotificationService';
import { TeamsNotificationService } from '@/services/notification/teamsNotificationService';

describe('NotificationFactory.getChatService', () => {
  const factory = NotificationFactory.getInstance();

  it('uses Telegram when the hotel has no notification type', () => {
    expect(factory.getChatService(undefined)).toMatchObject({
      kind: 'telegram',
    });
    expect(factory.getChatService(null)).toMatchObject({ kind: 'telegram' });
  });

  it('routes by the hotel notification type', () => {
    expect(factory.getChatService(NotificationType.TELEGRAM)).toMatchObject({
      kind: 'telegram',
    });
    expect(factory.getChatService(NotificationType.TEAMS)).toMatchObject({
      kind: 'teams',
    });
    expect(factory.getChatService(NotificationType.SLACK)).toMatchObject({
      kind: 'slack',
    });
    expect(factory.getChatService(NotificationType.EMAIL)).toMatchObject({
      kind: 'email',
    });
  });

  it('creates each provider once', () => {
    expect(factory.getChatService(NotificationType.TEAMS)).toBe(
      factory.getChatService(NotificationType.TEAMS),
    );
    expect(TeamsNotificationService).toHaveBeenCalledTimes(1);
  });

  it('creates the Slack service once', () => {
    expect(factory.getChatService(NotificationType.SLACK)).toBe(
      factory.getChatService(NotificationType.SLACK),
    );
    expect(SlackNotificationService).toHaveBeenCalledTimes(1);
  });
});
