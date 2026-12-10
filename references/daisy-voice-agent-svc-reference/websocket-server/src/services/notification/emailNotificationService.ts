import { BadRequestError } from '../../errors/BadRequestError';
import { HotelRepository } from '../../repositories/HotelRepository';
import { isEmailAddress } from '../../utils/emailAddress';
import { KpiStat, KpiStatValue, logKpi } from '../../utils/kpiLogger';
import logger from '../../utils/logger';
import { maskEmailAddresses } from '../../utils/maskContact';
import {
  EmailService,
  emailService as defaultEmailService,
} from '../email/emailService';
import { buildChatEmail, parseEmailRecipients } from './emailFormatting';
import { NotificationService } from './notificationAbstract';
import { NotificationChatContent, NotificationPayload } from './types';

export type EmailHotelLookup = Pick<
  HotelRepository,
  | 'findByTelegramCheckInGroupId'
  | 'findByTelegramAlertsChannelId'
  | 'findByTelegramTranscriptGroupId'
>;

export interface EmailNotificationServiceDeps {
  emailSender?: Pick<EmailService, 'sendEmail'>;
  hotels?: EmailHotelLookup;
}

/**
 * Hotel chat provider for hotels on `notification_type = 'email'`. `recipient`
 * is the address list stored in the hotel's telegram_*_group_id column: the
 * first address is `To`, the rest are CC'd. Receive-only: buttons are dropped,
 * and messages can't be edited, deleted or replied to.
 */
export class EmailNotificationService extends NotificationService {
  private readonly emailSender: Pick<EmailService, 'sendEmail'>;
  private readonly hotels: EmailHotelLookup;

  constructor(deps: EmailNotificationServiceDeps = {}) {
    super();
    this.emailSender = deps.emailSender ?? defaultEmailService;
    this.hotels = deps.hotels ?? new HotelRepository();
  }

  /** @returns the SES message id */
  async sendMessage(payload: NotificationPayload): Promise<string> {
    const content = payload.content as NotificationChatContent;
    const [to, ...cc] = parseEmailRecipients(payload.recipient);

    try {
      if (!to || ![to, ...cc].every(isEmailAddress)) {
        throw new BadRequestError(
          `Invalid email recipient list: ${maskEmailAddresses(payload.recipient)}`,
        );
      }
      const email = buildChatEmail(content);
      const messageId = await this.emailSender.sendEmail({
        to,
        cc: cc.length ? cc : undefined,
        fromName: 'Dextr AI',
        ...email,
      });
      await this.logSendKpi(KpiStat.EmailMessageSent, payload.recipient);
      return messageId;
    } catch (error) {
      logger.error(
        `EmailNotificationService: Failed to email chat message: ${maskEmailAddresses((error as Error).message)}`,
      );
      await this.logSendKpi(KpiStat.EmailMessageSendFailed, payload.recipient);
      throw error;
    }
  }

  /**
   * The service only knows the recipient, so the hotel for the `clientId`
   * dimension is found through the chat columns. A failed lookup leaves the
   * metric unattributed instead of failing the message.
   */
  private async logSendKpi(
    stat: KpiStatValue,
    recipient: string,
  ): Promise<void> {
    let clientId: string | undefined;
    try {
      const hotel =
        (await this.hotels.findByTelegramAlertsChannelId(recipient)) ??
        (await this.hotels.findByTelegramCheckInGroupId(recipient)) ??
        (await this.hotels.findByTelegramTranscriptGroupId(recipient));
      clientId = hotel?.assistant_phone_number;
    } catch (error) {
      logger.warn(
        `EmailNotificationService: Could not resolve hotel for KPI: ${(error as Error).message}`,
      );
    }
    logKpi({
      stat,
      value: 1,
      contextName: 'EmailNotificationService.sendMessage',
      clientId,
    });
  }
}
