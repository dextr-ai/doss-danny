import { SlackError } from '../../errors/SlackError';
import { ChatOutboundMessageRepository } from '../../repositories/ChatOutboundMessageRepository';
import { HotelRepository } from '../../repositories/HotelRepository';
import { KpiStat, KpiStatValue } from '../../utils/kpiLogger';
import logger from '../../utils/logger';
import {
  HttpSlackApiClient,
  SlackApiClient,
  SlackApiResponse,
} from '../slack/slackApiClient';
import { logSlackKpi } from '../slack/slackKpi';
import {
  getSlackTokenResolver,
  SlackHotelLookup,
  SlackTokenResolver,
} from '../slack/slackTokenResolver';
import { NotificationService } from './notificationAbstract';
import { buildSlackMessage } from './slackFormatting';
import { SlackChatMirror, SlackTelegramMirror } from './slackTelegramMirror';
import { NotificationChatContent, NotificationPayload } from './types';

export const SLACK_PROVIDER = 'slack';

const MAX_SEND_ATTEMPTS = 3;
const DEFAULT_RETRY_AFTER_MS = 1000;
const MAX_RETRY_AFTER_MS = 10000;

/** Slack rejected the bot token: the app was removed or the workspace is gone. */
const TOKEN_REJECTED_ERRORS = new Set([
  'invalid_auth',
  'token_revoked',
  'token_expired',
  'account_inactive',
  'not_authed',
]);

interface SlackHttpError {
  status?: number;
  response?: {
    headers?:
      | { get?(name: string): string | null | undefined }
      | Record<string, unknown>;
  };
}

function readRetryAfterSeconds(error: SlackHttpError): number {
  const headers = error.response?.headers as
    | { get?(name: string): unknown; [key: string]: unknown }
    | undefined;
  const raw = headers?.get
    ? headers.get('retry-after')
    : headers?.['retry-after'];
  return Number(raw);
}

export interface SlackNotificationServiceDeps {
  api?: SlackApiClient;
  resolver?: SlackTokenResolver;
  outboundMessages?: ChatOutboundMessageRepository;
  hotels?: SlackHotelLookup;
  sleep?: (ms: number) => Promise<void>;
  mirror?: SlackChatMirror;
}

/**
 * NotificationService for Slack channels. `recipient` is the Slack channel id
 * stored in the hotel's telegram_*_group_id columns; the bot token comes from
 * the hotel's Slack install (see SlackOAuthProvider).
 */
export class SlackNotificationService extends NotificationService {
  private readonly api: SlackApiClient;
  private readonly resolver: SlackTokenResolver;
  private readonly outboundMessages: ChatOutboundMessageRepository;
  private readonly hotels: SlackHotelLookup;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly mirror: SlackChatMirror;

  constructor(deps: SlackNotificationServiceDeps = {}) {
    super();
    this.api = deps.api ?? new HttpSlackApiClient();
    this.resolver = deps.resolver ?? getSlackTokenResolver();
    this.outboundMessages =
      deps.outboundMessages ?? new ChatOutboundMessageRepository();
    this.hotels = deps.hotels ?? new HotelRepository();
    this.sleep =
      deps.sleep ??
      ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.mirror = deps.mirror ?? new SlackTelegramMirror();
  }

  /** @returns the Slack message timestamp, which replies and reactions refer to */
  async sendMessage(payload: NotificationPayload): Promise<string> {
    const content = payload.content as NotificationChatContent;
    const channelId = payload.recipient.trim();

    try {
      const install = await this.resolver.resolveByChannel(channelId);
      const message = buildSlackMessage(content);
      const response = await this.call(
        'chat.postMessage',
        install.botToken,
        channelId,
        {
          channel: channelId,
          text: message.text,
          ...(message.blocks && { blocks: message.blocks }),
          ...(content.replyToMessageId && {
            thread_ts: String(content.replyToMessageId),
          }),
          unfurl_links: false,
          unfurl_media: false,
        },
      );

      const messageId = response.ts;
      if (!messageId) {
        throw new SlackError('Slack did not return a message timestamp');
      }

      await this.recordOutbound(channelId, messageId, content.message);
      logger.info(`Slack message sent: channel=${channelId} ts=${messageId}`);
      await this.logSendKpi(KpiStat.SlackMessageSent, channelId);
      void this.mirror.mirror(channelId, content);
      return messageId;
    } catch (error) {
      await this.logSendKpi(KpiStat.SlackMessageSendFailed, channelId);
      throw this.toSlackError('send', error);
    }
  }

  /**
   * Replaces the text (and buttons) of a message sent earlier. Omitting
   * `actions` removes any buttons the message had.
   */
  async editMessage(
    recipient: string,
    messageId: string | number,
    content: NotificationChatContent,
  ): Promise<void> {
    const channelId = recipient.trim();
    try {
      const install = await this.resolver.resolveByChannel(channelId);
      const message = buildSlackMessage(content);
      await this.call('chat.update', install.botToken, channelId, {
        channel: channelId,
        ts: String(messageId),
        text: message.text,
        blocks: message.blocks ?? [],
      });
      await this.recordOutbound(channelId, String(messageId), content.message);
    } catch (error) {
      throw this.toSlackError('edit', error);
    }
  }

  async deleteMessage(
    recipient: string,
    messageId: string | number,
  ): Promise<void> {
    const channelId = recipient.trim();
    try {
      const install = await this.resolver.resolveByChannel(channelId);
      await this.call('chat.delete', install.botToken, channelId, {
        channel: channelId,
        ts: String(messageId),
      });
    } catch (error) {
      throw this.toSlackError('delete', error);
    }
  }

  private async recordOutbound(
    channelId: string,
    messageId: string,
    text: string,
  ): Promise<void> {
    await this.outboundMessages
      .record({
        provider: SLACK_PROVIDER,
        channel_id: channelId,
        message_id: messageId,
        text,
      })
      .catch((error: unknown) => {
        logger.warn(
          `SlackNotificationService: Could not store message ${messageId}: ${(error as Error).message}`,
        );
      });
  }

  private logSendKpi(stat: KpiStatValue, channelId: string): Promise<void> {
    return logSlackKpi({
      stat,
      contextName: 'SlackNotificationService.sendMessage',
      channelId,
      hotels: this.hotels,
    });
  }

  /** Calls the Slack API and turns an `ok: false` answer into a SlackError. */
  private async call(
    method: string,
    token: string,
    channelId: string,
    body: Record<string, unknown>,
  ): Promise<SlackApiResponse> {
    const response = await this.withRetry(() =>
      this.api.call(method, token, body),
    );
    if (!response.ok) {
      await this.throwForSlackError(method, response.error, channelId);
    }
    return response;
  }

  private async throwForSlackError(
    method: string,
    code: string | undefined,
    channelId: string,
  ): Promise<never> {
    const error = code ?? 'unknown_error';
    if (TOKEN_REJECTED_ERRORS.has(error)) {
      await this.resolver
        .markDisabled(channelId)
        .catch((markError: unknown) => {
          logger.error(
            `SlackNotificationService: Could not disable the Slack install: ${(markError as Error).message}`,
          );
        });
      throw new SlackError(
        `Slack rejected the bot token (${error}) for channel ${channelId}. The app was removed from the workspace; generate a new install link.`,
      );
    }
    if (error === 'not_in_channel') {
      throw new SlackError(
        `Daisy is not in Slack channel ${channelId}. Invite it there with /invite @Daisy.`,
      );
    }
    if (error === 'channel_not_found') {
      throw new SlackError(
        `Slack channel ${channelId} was not found. Check the channel ID, and for a private channel that Daisy was invited.`,
      );
    }
    if (error === 'is_archived') {
      throw new SlackError(`Slack channel ${channelId} is archived.`);
    }
    throw new SlackError(`Slack API ${method} error: ${error}`);
  }

  /** Slack answers 429 under load; honour Retry-After a few times before giving up. */
  private async withRetry<T>(call: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await call();
      } catch (error) {
        const httpError = error as SlackHttpError;
        if (httpError.status !== 429 || attempt >= MAX_SEND_ATTEMPTS) {
          throw error;
        }
        const retryAfterSeconds = readRetryAfterSeconds(httpError);
        const delay =
          Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
            ? retryAfterSeconds * 1000
            : DEFAULT_RETRY_AFTER_MS;
        logger.warn(
          `SlackNotificationService: Throttled (429), retrying in ${delay}ms (attempt ${attempt})`,
        );
        await this.sleep(Math.min(delay, MAX_RETRY_AFTER_MS));
      }
    }
  }

  private toSlackError(operation: string, error: unknown): SlackError {
    if (error instanceof SlackError) {
      return error;
    }
    const detail = (error as Error)?.message ?? JSON.stringify(error);
    const message = `Slack API ${operation} error: ${detail}`;
    logger.error(message);
    return new SlackError(message);
  }
}
