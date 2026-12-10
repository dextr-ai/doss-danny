import { Router } from 'express';
import { SlackWebhookController } from '../controller/webhooks/slackWebhookController';
import { StripeWebhookController } from '../controller/webhooks/stripeWebhookController';
import { TeamsWebhookController } from '../controller/webhooks/teamsWebhookController';
import { TelegramWebhookController } from '../controller/webhooks/telegramWebhookController';
import { UrgentAlertWebhookController } from '../controller/webhooks/urgentAlertWebhookController';
import { VapiWebhookController } from '../controller/webhooks/vapi.webhook.controller';
import { urgentAlertService } from '../services/escalation/urgentAlertService';
import { getSlackWebhookService } from '../services/slack/slackWebhookService';
import { stripeWebhookService } from '../services/stripe/webhook/stripeWebhookService';
import { getTeamsWebhookService } from '../services/teams/teamsWebhookService';
import { telegramWebhookService } from '../services/telegram/telegramWebhookService';
import { vapiWebhookService } from '../services/vapi/webhook/vapi.webhook.service';

const webhookRouter = Router();

const stripeController = new StripeWebhookController(stripeWebhookService);
const vapiController = new VapiWebhookController(vapiWebhookService);
const telegramController = new TelegramWebhookController(
  telegramWebhookService,
);
const teamsController = new TeamsWebhookController(getTeamsWebhookService);
const slackController = new SlackWebhookController(getSlackWebhookService);
const urgentAlertController = new UrgentAlertWebhookController(
  urgentAlertService,
);

webhookRouter.use('/stripe', stripeController.router);
webhookRouter.use('/vapi', vapiController.router);
webhookRouter.use('/telegram', telegramController.router);
webhookRouter.use('/teams', teamsController.router);
webhookRouter.use('/slack', slackController.router);
// Twilio, when someone presses 1 on an urgent alert call.
webhookRouter.use('/urgent-alert', urgentAlertController.router);

export default webhookRouter;
