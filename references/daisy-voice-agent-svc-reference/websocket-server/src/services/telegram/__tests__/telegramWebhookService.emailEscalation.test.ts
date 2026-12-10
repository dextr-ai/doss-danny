const mockHttpPost = jest.fn();
const mockSendMessage = jest.fn();
const mockEditMessage = jest.fn();

jest.mock('@/utils/httpClient', () => ({
  createHttpClient: jest.fn(() => ({
    get: jest.fn(),
    post: mockHttpPost,
    interceptors: {
      request: { use: jest.fn() },
      response: { use: jest.fn() },
    },
  })),
}));

jest.mock('@/config', () => ({
  __esModule: true,
  default: {
    ...jest.requireActual('@/config').default,
    TELEGRAM_BOT_TOKEN: 'bot-token',
    TELEGRAM_BOT_TOKEN_PREFIX: '777',
  },
}));

jest.mock('@/services/notification/telegramNotificationService', () => ({
  ...jest.requireActual('@/services/notification/telegramNotificationService'),
  __esModule: true,
  default: { sendMessage: mockSendMessage, editMessage: mockEditMessage },
}));

import {
  TelegramMessage,
  TelegramUpdate,
} from '@/dtos/telegram/TelegramUpdate';
import { Hotel } from '@/models/Hotel';
import { HotelRepository } from '@/repositories/HotelRepository';
import { ChatInteractionService } from '@/services/chat/chatInteractionService';
import { EscalationService } from '@/services/escalation/escalationService';
import { HotelConfigurationService } from '@/services/hotelConfiguration/hotelConfigurationService';
import { TelegramWebhookService } from '@/services/telegram/telegramWebhookService';

const CHECK_IN_CHAT = -100123;
const ESCALATION_ID = '3f2b8c1e-5d47-4a9b-8e21-0c6f7a9d1b34';
const HOTEL = { id: 'hotel-1', name: 'Test Hotel' } as Hotel;
const CARD_TEXT =
  'Confirm your message:\n\nGuest: thread-1\n────────MESSAGE────────\nHello Jane\n────────MESSAGE────────';
const CHAT = { id: CHECK_IN_CHAT, type: 'supergroup' as const };
const MANAGER = { id: 4242, is_bot: false, first_name: 'Mia' };
const BOT = { id: 777, is_bot: true, first_name: 'Daisy' };

function createHarness() {
  const hotelRepository = {
    findByTelegramCheckInGroupId: jest.fn().mockResolvedValue(HOTEL),
    findByTelegramTranscriptGroupId: jest.fn().mockResolvedValue(null),
  };
  const chat = {
    buildEmailEscalationReplyCard: jest.fn().mockResolvedValue(null),
    handleEmailEscalationAction: jest
      .fn()
      .mockResolvedValue({ text: '✅ Sent:\n\nHello Jane' }),
    handleEscalationReply: jest.fn().mockResolvedValue(undefined),
  };
  const service = new TelegramWebhookService(
    'secret',
    hotelRepository as unknown as HotelRepository,
    {} as HotelConfigurationService,
    {} as EscalationService,
    chat as unknown as ChatInteractionService,
  );
  return { service, hotelRepository, chat };
}

function replyUpdate(overrides: Partial<TelegramMessage> = {}): TelegramUpdate {
  return {
    update_id: 1,
    message: {
      message_id: 501,
      from: MANAGER,
      chat: CHAT,
      date: 1700000100,
      text: 'Hello Jane',
      reply_to_message: {
        message_id: 500,
        from: BOT,
        chat: CHAT,
        date: 1700000000,
        text: 'New Escalation Received:\nNeeds help\n📞 Customer Phone: thread-1',
      },
      ...overrides,
    },
  };
}

function clickUpdate(data: string): TelegramUpdate {
  return {
    update_id: 2,
    callback_query: {
      id: 'cb-1',
      from: MANAGER,
      data,
      message: {
        message_id: 502,
        from: BOT,
        chat: CHAT,
        date: 1700000200,
        text: CARD_TEXT,
      },
    },
  };
}

beforeEach(() => {
  mockHttpPost.mockReset().mockResolvedValue({ data: {} });
  mockSendMessage.mockReset().mockResolvedValue(600);
  mockEditMessage.mockReset().mockResolvedValue(undefined);
});

describe('TelegramWebhookService email escalation replies', () => {
  it('posts the card under the reply and sends nothing', async () => {
    const { service, chat } = createHarness();
    const card = {
      message: CARD_TEXT,
      actions: [[{ text: '📤 Send', data: `esc_send:${ESCALATION_ID}` }]],
    };
    chat.buildEmailEscalationReplyCard.mockResolvedValue(card);

    await service.handleWebhookMessage(replyUpdate());

    expect(chat.buildEmailEscalationReplyCard).toHaveBeenCalledWith({
      hotel: HOTEL,
      externalMessageId: '500',
      text: 'Hello Jane',
    });
    expect(mockSendMessage).toHaveBeenCalledTimes(1);
    expect(mockSendMessage).toHaveBeenCalledWith({
      recipient: String(CHECK_IN_CHAT),
      content: { ...card, replyToMessageId: 501, messageThreadId: undefined },
    });
    expect(chat.handleEscalationReply).not.toHaveBeenCalled();
  });

  it('keeps the existing flow when the reply is not for an email escalation', async () => {
    const { service, chat } = createHarness();

    await service.handleWebhookMessage(replyUpdate());

    expect(mockSendMessage).not.toHaveBeenCalled();
    expect(chat.handleEscalationReply).toHaveBeenCalledWith(
      expect.objectContaining({ hotel: HOTEL, managerResponse: 'Hello Jane' }),
    );
  });

  it('does not preview a reply that carries an image', async () => {
    const { service, chat } = createHarness();

    await service.handleWebhookMessage(
      replyUpdate({
        text: undefined,
        caption: 'See attached',
        photo: [{ file_id: 'f1', file_unique_id: 'u1', width: 1, height: 1 }],
      }),
    );

    expect(chat.buildEmailEscalationReplyCard).not.toHaveBeenCalled();
  });
});

describe('TelegramWebhookService email escalation buttons', () => {
  it('hands the card text to the action and replaces the card with the outcome', async () => {
    const { service, hotelRepository, chat } = createHarness();

    await service.handleWebhookMessage(
      clickUpdate(`esc_send:${ESCALATION_ID}`),
    );

    expect(hotelRepository.findByTelegramCheckInGroupId).toHaveBeenCalledWith(
      String(CHECK_IN_CHAT),
    );
    expect(chat.handleEmailEscalationAction).toHaveBeenCalledWith({
      hotel: HOTEL,
      action: 'esc_send',
      escalationId: ESCALATION_ID,
      cardText: CARD_TEXT,
    });
    expect(mockEditMessage).toHaveBeenCalledWith(String(CHECK_IN_CHAT), 502, {
      message: '✅ Sent:\n\nHello Jane',
      actions: undefined,
    });
  });

  it('resolves silently from the card', async () => {
    const { service, chat } = createHarness();

    await service.handleWebhookMessage(
      clickUpdate(`esc_silent:${ESCALATION_ID}`),
    );

    expect(chat.handleEmailEscalationAction).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'esc_silent',
        escalationId: ESCALATION_ID,
      }),
    );
  });

  it('ignores a click from a chat that is not a check-in group', async () => {
    const { service, hotelRepository, chat } = createHarness();
    hotelRepository.findByTelegramCheckInGroupId.mockResolvedValue(null);

    await service.handleWebhookMessage(
      clickUpdate(`esc_send:${ESCALATION_ID}`),
    );

    expect(chat.handleEmailEscalationAction).not.toHaveBeenCalled();
    expect(mockEditMessage).not.toHaveBeenCalled();
  });
});
