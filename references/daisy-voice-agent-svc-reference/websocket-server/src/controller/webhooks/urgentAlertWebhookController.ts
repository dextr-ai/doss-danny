import { Request, Response, Router, urlencoded } from 'express';
import { UrgentAlertService } from '../../services/escalation/urgentAlertService';
import logger from '../../utils/logger';

/**
 * Twilio's request when someone presses a key on an urgent alert call
 * (`call_forwarding_configuration.urgent_alert`). The link carries a token
 * only Daisy can make, so the route needs no other credential.
 */
export class UrgentAlertWebhookController {
  public router: Router;

  constructor(
    private readonly service: Pick<UrgentAlertService, 'acknowledge'>,
  ) {
    this.router = Router();
    this.router.post(
      '/:alertId/ack',
      urlencoded({ extended: false }),
      this.acknowledge.bind(this),
    );
  }

  public async acknowledge(req: Request, res: Response): Promise<void> {
    try {
      const token = typeof req.query.token === 'string' ? req.query.token : '';
      const body = (req.body ?? {}) as { Digits?: string; To?: string };
      const twiml = await this.service.acknowledge(
        req.params.alertId,
        token,
        body.Digits,
        body.To,
      );
      if (twiml === null) {
        res.status(403).send('Forbidden');
        return;
      }
      res.type('text/xml').send(twiml);
    } catch (error) {
      logger.error('UrgentAlertWebhookController: acknowledge failed', {
        alertId: req.params.alertId,
        error: error instanceof Error ? error.message : String(error),
      });
      res
        .type('text/xml')
        .send(
          '<Response><Say>Sorry, something went wrong. Please check the alerts channel.</Say></Response>',
        );
    }
  }
}
