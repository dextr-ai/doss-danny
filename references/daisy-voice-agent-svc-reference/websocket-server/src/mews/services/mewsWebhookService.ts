import config from '../../config';
import { SlackService } from '../../services/slack/slackService';
import { KpiStat, logKpi } from '../../utils/kpiLogger';
import logger from '../../utils/logger';
import {
  MewsIntegrationWebhookPayload,
  MewsWebhookPayload,
  MewsWebhookResponse,
} from '../types';

const SLACK_FIELD_MAX_LENGTH = 200;

const TOKEN_EMAIL_NOTE =
  'Mews emails the token to our partner contact (devops@dextr.ai); a hotel Admin can show it with 2FA under Marketplace → My subscriptions → Edit.';

/**
 * Mews-supplied strings are caller-controlled text that lands in a Slack
 * message, so backticks and angle brackets (`<!channel>`, `<url|text>`) are
 * stripped, `&` is escaped the way Slack requires, and line breaks collapse so a
 * value can't fake extra lines.
 */
function sanitizeSlackText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[`<>]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, SLACK_FIELD_MAX_LENGTH);
}

export class MewsWebhookService {
  constructor(
    private readonly slackService: SlackService = new SlackService(),
  ) {}

  /**
   * Only `IntegrationCreated` does anything: it relays the enterprise name
   * and ID, requestor and creation time to one Slack alert. A failed Slack post is
   * rethrown so the controller answers 500 and Mews retries — losing the alert
   * silently is worse than a duplicate. `Data.AccessToken` is never posted or
   * logged.
   */
  async handleIntegrationWebhookEvent(
    payload: MewsIntegrationWebhookPayload,
  ): Promise<MewsWebhookResponse> {
    if (payload.Action !== 'IntegrationCreated') {
      const action = sanitizeSlackText(payload.Action);
      logger.info(
        `MewsWebhookService: Ignoring integration webhook action=${action}`,
      );
      return {
        success: true,
        message: `Mews integration action ${action} ignored`,
      };
    }

    const data = payload.Data;
    const enterpriseId = sanitizeSlackText(data?.Enterprise?.Id) || 'unknown';
    const integrationId = sanitizeSlackText(data?.Integration?.Id) || 'unknown';

    logger.info(
      `MewsWebhookService: IntegrationCreated enterpriseId=${enterpriseId} integrationId=${integrationId}`,
    );

    logKpi({
      stat: KpiStat.MewsIntegrationCreated,
      value: 1,
      contextName: 'MewsWebhookService.handleIntegrationWebhookEvent',
      clientId: enterpriseId,
    });

    const enterpriseName =
      sanitizeSlackText(data?.Enterprise?.Name) || 'unknown';
    const requestor =
      [data?.Requestor?.Name, data?.Requestor?.Email]
        .map(sanitizeSlackText)
        .filter(Boolean)
        .join(', ') || 'not provided';
    const createdUtc = sanitizeSlackText(data?.CreatedUtc) || 'unknown';

    const lines = [
      ':key: *Mews integration connected*',
      `> *Enterprise*      ${enterpriseName}`,
      `> *Enterprise ID*   ${enterpriseId}`,
      `> *Requestor*       ${requestor}`,
      `> *Created (UTC)*   ${createdUtc}`,
      TOKEN_EMAIL_NOTE,
    ];

    await this.slackService.sendMessage({
      recipient: config.DEXTR_SLACK_WEBHOOK_URL,
      content: { message: lines.filter(Boolean).join('\n') },
    });

    return {
      success: true,
      message: 'Mews IntegrationCreated alert sent',
    };
  }

  async handleWebhookEvent(
    payload: MewsWebhookPayload,
  ): Promise<MewsWebhookResponse> {
    if (!payload?.Events?.length) {
      logger.warn(
        'MewsWebhookService: Ignoring webhook payload without events',
        { enterpriseId: payload?.EnterpriseId },
      );
      return {
        success: true,
        message: 'Mews webhook payload ignored because no events were sent',
      };
    }

    logger.info(
      `MewsWebhookService: Received webhook enterpriseId=${payload.EnterpriseId} integrationId=${payload.IntegrationId} events=${payload.Events.map((e) => e.Discriminator).join(',')}`,
    );

    // switch (event.Discriminator) {
    //   case 'ServiceOrderUpdated':
    //     return await this.handleServiceOrderUpdated(event);
    //   case 'CustomerAdded':
    //   case 'CustomerUpdated':
    //     return await this.handleCustomerUpdated(event);
    //   case 'PaymentUpdated':
    //     return await this.handlePaymentUpdated(event);
    //   default:
    //     logger.warn(`MewsWebhookService: Ignoring unhandled event type=${event.Discriminator}`);
    //     return { success: true, message: `Event type ${event.Discriminator} ignored` };
    // }
    return {
      success: true,
      message: 'Mews webhook events received but not processed yet',
    };
  }
}

export const mewsWebhookService = new MewsWebhookService();
