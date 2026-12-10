import config from '../../config';
import logger from '../../utils/logger';
import { NotificationService } from './notificationAbstract';
import { TelegramNotificationService } from './telegramNotificationService';
import { NotificationChatContent } from './types';

/** Telegram rejects message text longer than 4096 characters. */
const TELEGRAM_MAX_TEXT_LENGTH = 4096;

/** Splits text into Telegram-sized parts, preferring line breaks. */
export function splitForTelegram(
  text: string,
  max = TELEGRAM_MAX_TEXT_LENGTH,
): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const cut = rest.lastIndexOf('\n', max);
    const end = cut > 0 ? cut : max;
    parts.push(rest.slice(0, end));
    rest = rest.slice(cut > 0 ? end + 1 : end);
  }
  parts.push(rest);
  return parts;
}

/**
 * Readable plain text of a chat message written in Telegram HTML or MarkdownV2,
 * so the copy can be sent without a parse mode (guest text with "<" or a split
 * inside a tag would otherwise make Telegram reject it). Links keep their URL.
 */
export function toPlainText(
  message: string,
  parseMode?: NotificationChatContent['parseMode'],
): string {
  if (parseMode === 'HTML') {
    return message
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<a\s+[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, '$2 ($1)')
      .replace(
        /<\/?(b|strong|i|em|u|ins|s|strike|del|code|pre|span|tg-spoiler|blockquote)(\s[^>]*)?>/gi,
        '',
      )
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&');
  }
  if (parseMode === 'MarkdownV2') {
    return message
      .replace(/\[([^\]]*)\]\(([^)]*)\)/g, '$1 ($2)')
      .replace(/\\([_*[\]()~`>#+\-=|{}.!\\])/g, '$1');
  }
  return message;
}

/** Copies a Slack chat message somewhere else. Never throws. */
export interface SlackChatMirror {
  mirror(
    slackChannelId: string,
    content: NotificationChatContent,
  ): Promise<void>;
}

/**
 * Temporary: copies Daisy's messages for the Slack channels listed in
 * `SLACK_TELEGRAM_MIRROR` to Telegram chats, so the Dextr team can follow a
 * Slack hotel during go-live. Copies are plain text without buttons or
 * threads (staff act in Slack). A failed copy is only logged and never affects
 * the Slack send.
 */
export class SlackTelegramMirror implements SlackChatMirror {
  private telegram?: NotificationService;

  constructor(
    private readonly channels: Record<
      string,
      string
    > = config.SLACK_TELEGRAM_MIRROR,
    private readonly createTelegram: () => NotificationService = () =>
      new TelegramNotificationService(),
  ) {}

  async mirror(
    slackChannelId: string,
    content: NotificationChatContent,
  ): Promise<void> {
    const chatId = this.channels[slackChannelId];
    if (!chatId) {
      return;
    }
    try {
      this.telegram ??= this.createTelegram();
      const text = toPlainText(content.message, content.parseMode);
      for (const part of splitForTelegram(text)) {
        await this.telegram.sendMessage({
          recipient: chatId,
          content: { message: part },
        });
      }
    } catch (error) {
      logger.warn(
        `Telegram mirror of a Slack message failed: channel=${slackChannelId} error=${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
