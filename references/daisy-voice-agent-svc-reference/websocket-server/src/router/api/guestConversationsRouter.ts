import { RequestHandler, Router } from 'express';
import {
  guestMessagesController,
  sendGuestMessageError,
} from '../../controller/protected/guestMessagesController';
import { neverLogBodies } from '../../middleware/requestLogger';

/**
 * Replies to guests for the api-gateway, mounted at /api/guest-conversations behind authMiddleware.
 * Token-scoped: the hotel comes from the core JWT (see AUTH_CORE_TOKEN_SCOPED_PREFIXES).
 */
const guestConversationsRouter = Router();

guestConversationsRouter.use(neverLogBodies);
guestConversationsRouter.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

guestConversationsRouter.post(
  '/:id/messages',
  guestMessagesController.send.bind(guestMessagesController) as RequestHandler,
);

guestConversationsRouter.all('/:id/messages', (_req, res) => {
  res.setHeader('Allow', 'POST');
  sendGuestMessageError(res, 405, 'method_not_allowed', 'Only POST is allowed');
});

guestConversationsRouter.use((_req, res) => {
  sendGuestMessageError(res, 404, 'not_found', 'No such endpoint');
});

export default guestConversationsRouter;
