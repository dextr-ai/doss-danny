import { RequestHandler, Router } from 'express';
import { guestLogsController } from '../../controller/protected/guestLogsController';
import { sendGuestLogsError } from '../../guestLogs/errors';
import { neverLogBodies } from '../../middleware/requestLogger';

/**
 * Read-only guest conversation logs for the api-gateway, mounted at /api/guest-logs behind authMiddleware.
 * Token-scoped: the hotel comes from the core JWT (see AUTH_CORE_TOKEN_SCOPED_PREFIXES).
 */
const guestLogsRouter = Router();

guestLogsRouter.use(neverLogBodies);

// Guest data: never cached. Only GET is served: HEAD is refused like the writes, or Express
// would answer it from the GET routes.
guestLogsRouter.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'GET') {
    next();
    return;
  }
  res.setHeader('Allow', 'GET');
  sendGuestLogsError(
    res,
    405,
    'method_not_allowed',
    'Guest logs are read-only: only GET is allowed',
  );
});

guestLogsRouter.get(
  '/calls',
  guestLogsController.listCalls.bind(guestLogsController) as RequestHandler,
);
guestLogsRouter.get(
  '/calls/:id',
  guestLogsController.getCall.bind(guestLogsController) as RequestHandler,
);
guestLogsRouter.get(
  '/conversations',
  guestLogsController.listConversations.bind(
    guestLogsController,
  ) as RequestHandler,
);
guestLogsRouter.get(
  '/conversations/:id',
  guestLogsController.getConversation.bind(
    guestLogsController,
  ) as RequestHandler,
);
guestLogsRouter.get(
  '/daily-volumes',
  guestLogsController.getDailyVolumes.bind(
    guestLogsController,
  ) as RequestHandler,
);

guestLogsRouter.use((_req, res) => {
  sendGuestLogsError(res, 404, 'not_found', 'No such endpoint');
});

export default guestLogsRouter;
