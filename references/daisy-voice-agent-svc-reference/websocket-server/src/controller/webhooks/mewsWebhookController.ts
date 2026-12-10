import { timingSafeEqual } from 'crypto';
import { Request, Response, Router } from 'express';
import config from '../../config';
import { MewsWebhookService } from '../../mews/services/mewsWebhookService';
import {
  MewsIntegrationWebhookPayload,
  MewsWebhookPayload,
} from '../../mews/types';
import { isMewsIntegrationWebhookPayload } from '../../mews/utils/integrationWebhook';
import logger from '../../utils/logger';

export class MewsWebhookController {
  private mewsWebhookService: MewsWebhookService;
  public router: Router;

  constructor(mewsWebhookService: MewsWebhookService) {
    this.mewsWebhookService = mewsWebhookService;
    this.router = Router();

    this.router.post('/', this.handleWebhook.bind(this));
  }

  public async handleWebhook(req: Request, res: Response): Promise<void> {
    if (isMewsIntegrationWebhookPayload(req.body)) {
      await this.handleIntegrationWebhook(req, res, req.body);
      return;
    }

    const payload = req.body as MewsWebhookPayload;

    try {
      logger.info(
        `MewsWebhookController: Received webhook enterpriseId=${payload?.EnterpriseId}`,
      );

      const result = await this.mewsWebhookService.handleWebhookEvent(payload);

      res.status(200).json(result);
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      logger.error(`MewsWebhookController: Webhook error: ${errorMessage}`, {
        error,
      });

      if (errorMessage.startsWith('Webhook Error:')) {
        res.status(400).json({
          success: false,
          error: errorMessage,
        });
      } else {
        res.status(500).json({
          success: false,
          error: 'Error processing Mews webhook event',
        });
      }
    }
  }

  /**
   * Mews authenticates Integration webhooks only with a shared secret in the
   * URL (`?Token=...`). Neither that token nor the body (which carries the
   * hotel's access token) is logged here, and requestLogger redacts both.
   */
  private async handleIntegrationWebhook(
    req: Request,
    res: Response,
    payload: MewsIntegrationWebhookPayload,
  ): Promise<void> {
    const expectedToken = config.MEWS_INTEGRATION_WEBHOOK_TOKEN;
    if (!expectedToken) {
      logger.error(
        'MewsWebhookController: MEWS_INTEGRATION_WEBHOOK_TOKEN is not configured, refusing integration webhook',
      );
      res.status(500).json({
        success: false,
        error: 'Mews integration webhook is not configured',
      });
      return;
    }

    if (!this.isTokenValid(req.query.Token, expectedToken)) {
      logger.warn(
        'MewsWebhookController: Integration webhook rejected, missing or invalid token',
      );
      res.status(403).json({ success: false, error: 'Forbidden' });
      return;
    }

    try {
      const result =
        await this.mewsWebhookService.handleIntegrationWebhookEvent(payload);
      res.status(200).json(result);
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      logger.error(
        `MewsWebhookController: Integration webhook error: ${errorMessage}`,
      );
      res.status(500).json({
        success: false,
        error: 'Error processing Mews integration webhook event',
      });
    }
  }

  private isTokenValid(provided: unknown, expected: string): boolean {
    if (typeof provided !== 'string') return false;
    const providedBuffer = Buffer.from(provided);
    const expectedBuffer = Buffer.from(expected);
    return (
      providedBuffer.length === expectedBuffer.length &&
      timingSafeEqual(providedBuffer, expectedBuffer)
    );
  }
}
