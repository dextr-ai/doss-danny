import express, { NextFunction, Request, Response, Router } from 'express';
import config from '../../config';
import { isSlackWebhookConfigured } from '../../services/slack/slackConfig';
import {
  SLACK_SIGNATURE_HEADER,
  SLACK_TIMESTAMP_HEADER,
  verifySlackSignature,
} from '../../services/slack/slackSignature';
import {
  SlackEventEnvelope,
  SlackInteractionPayload,
  SlackWebhookService,
} from '../../services/slack/slackWebhookService';
import logger from '../../utils/logger';

const SLACK_RETRY_HEADER = 'x-slack-retry-num';

export class SlackWebhookController {
  public router: Router;

  constructor(
    private slackWebhookService: () => SlackWebhookService,
    private isConfigured: () => boolean = isSlackWebhookConfigured,
    private signingSecret: () => string = () => config.SLACK_APP_SIGNING_SECRET,
  ) {
    this.router = Router();

    // Signing needs the exact bytes Slack sent, so the body is kept raw here
    // (app.ts leaves /webhook/slack unparsed).
    const rawBody = express.raw({ type: '*/*', limit: '1mb' });

    /** Events API: messages, reactions, installs and uninstalls. */
    this.router.post(
      '/events',
      rawBody,
      this.requireConfigured.bind(this),
      this.handleEvents.bind(this),
    );
    /** Interactivity: button clicks. */
    this.router.post(
      '/interactions',
      rawBody,
      this.requireConfigured.bind(this),
      this.handleInteractions.bind(this),
    );
    this.router.get('/', this.healthCheck.bind(this));
  }

  public requireConfigured(
    _req: Request,
    res: Response,
    next: NextFunction,
  ): void {
    if (!this.isConfigured()) {
      logger.warn(
        'Slack webhook called but the Slack signing secret is not set',
      );
      res.status(503).json({ ok: false, error: 'Slack is not configured' });
      return;
    }
    next();
  }

  public async handleEvents(req: Request, res: Response): Promise<void> {
    const rawBody = this.authorize(req, res);
    if (rawBody === null) {
      return;
    }

    let envelope: SlackEventEnvelope & { challenge?: string };
    try {
      envelope = JSON.parse(rawBody);
    } catch {
      res.status(400).json({ ok: false, error: 'Invalid JSON' });
      return;
    }

    if (envelope.type === 'url_verification') {
      res.status(200).json({ challenge: envelope.challenge });
      return;
    }

    // Slack retries when our answer is slow. The first delivery is already
    // being handled, and handling it twice would send a reply twice.
    if (req.headers[SLACK_RETRY_HEADER]) {
      res.status(200).json({ ok: true });
      return;
    }

    // Slack wants an answer within 3 seconds; the work can take longer.
    res.status(200).json({ ok: true });
    void this.slackWebhookService()
      .handleEvent(envelope)
      .catch((error: unknown) => {
        logger.error(`Slack event error: ${(error as Error).message}`);
      });
  }

  public async handleInteractions(req: Request, res: Response): Promise<void> {
    const rawBody = this.authorize(req, res);
    if (rawBody === null) {
      return;
    }

    let payload: SlackInteractionPayload;
    try {
      const encoded = new URLSearchParams(rawBody).get('payload');
      if (!encoded) {
        res.status(400).json({ ok: false, error: 'Missing payload' });
        return;
      }
      payload = JSON.parse(encoded);
    } catch {
      res.status(400).json({ ok: false, error: 'Invalid payload' });
      return;
    }

    res.status(200).send();
    void this.slackWebhookService()
      .handleInteraction(payload)
      .catch((error: unknown) => {
        logger.error(`Slack interaction error: ${(error as Error).message}`);
      });
  }

  public async healthCheck(_req: Request, res: Response): Promise<void> {
    res.status(200).json({
      status: 'ok',
      service: 'slack-webhook',
      timestamp: new Date().toISOString(),
    });
  }

  /**
   * Verifies Slack's signature over the raw body.
   * @returns the raw body, or null after answering 401
   */
  private authorize(req: Request, res: Response): string | null {
    const body: unknown = req.body;
    const rawBody = Buffer.isBuffer(body)
      ? body.toString('utf8')
      : typeof body === 'string'
        ? body
        : '';

    const valid = verifySlackSignature({
      signingSecret: this.signingSecret(),
      timestamp: req.header(SLACK_TIMESTAMP_HEADER),
      signature: req.header(SLACK_SIGNATURE_HEADER),
      rawBody,
    });
    if (!valid) {
      logger.warn('Invalid Slack request signature');
      res.status(401).json({ ok: false, error: 'Unauthorized' });
      return null;
    }
    return rawBody;
  }
}
