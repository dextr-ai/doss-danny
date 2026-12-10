import { Router } from 'express';
import availabilitySheetRouter from './availabilitySheetRouter';
import escalationRouter from './escalationRouter';
import guestConversationsRouter from './guestConversationsRouter';
import guestEscalationsRouter from './guestEscalationsRouter';
import guestLogsRouter from './guestLogsRouter';
import hotelRouter from './hotelRoute';
import paymentRouter from './paymentRouter';
import reservationRouter from './reservationRouter';
import sessionRouter from './sessionRouter';

const coreRouter = Router();

coreRouter.use('/hotel', hotelRouter);
coreRouter.use('/sessions', sessionRouter);
coreRouter.use('/escalations', escalationRouter);
coreRouter.use('/reservations', reservationRouter);
coreRouter.use('/payments', paymentRouter);
coreRouter.use('/agent-tools/availability-sheet', availabilitySheetRouter);
// Read-only guest conversation logs for the api-gateway (core JWT; hotel from the token).
coreRouter.use('/guest-logs', guestLogsRouter);
// Replies to guests for the api-gateway (core JWT with conversations:send; hotel from the token).
coreRouter.use('/guest-conversations', guestConversationsRouter);
// Escalations for the api-gateway (core JWT; hotel from the token).
coreRouter.use('/guest-escalations', guestEscalationsRouter);

export default coreRouter;
