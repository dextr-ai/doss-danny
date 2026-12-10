import { RequestHandler, Router } from 'express';
import { EscalationController } from '../controller/escalationController';
import {
  setSessionData,
  validatePhoneNumber,
} from '../middleware/validatePhoneNumberAndSetSession';
import escalationService from '../services/escalation/escalationService';

const router = Router();
router.use(validatePhoneNumber);
router.use(setSessionData);

const escalationController = new EscalationController(escalationService);

router.post('/', escalationController.createEscalation as RequestHandler);
// The caller's own messages from the last 7 days (read-only).
router.post(
  '/recent',
  escalationController.getRecentMessages as RequestHandler,
);
router.post(
  '/business-inquiry',
  escalationController.createBusinessInquiry as RequestHandler,
);

export default router;
