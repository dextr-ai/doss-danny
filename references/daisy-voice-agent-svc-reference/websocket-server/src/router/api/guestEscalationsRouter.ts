import { RequestHandler, Router } from 'express';
import {
  guestEscalationsController,
  sendGuestEscalationError,
} from '../../controller/protected/guestEscalationsController';
import { neverLogBodies } from '../../middleware/requestLogger';

/**
 * Escalations for the api-gateway, mounted at /api/guest-escalations behind authMiddleware.
 * Token-scoped: the hotel comes from the core JWT (see AUTH_CORE_TOKEN_SCOPED_PREFIXES).
 */
const guestEscalationsRouter = Router();

guestEscalationsRouter.use(neverLogBodies);
guestEscalationsRouter.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

guestEscalationsRouter.get(
  '/',
  guestEscalationsController.list.bind(
    guestEscalationsController,
  ) as RequestHandler,
);
guestEscalationsRouter.get(
  '/:id',
  guestEscalationsController.get.bind(
    guestEscalationsController,
  ) as RequestHandler,
);
guestEscalationsRouter.post(
  '/:id/status',
  guestEscalationsController.setStatus.bind(
    guestEscalationsController,
  ) as RequestHandler,
);

guestEscalationsRouter.use((_req, res) => {
  sendGuestEscalationError(res, 404, 'not_found', 'No such endpoint');
});

export default guestEscalationsRouter;
