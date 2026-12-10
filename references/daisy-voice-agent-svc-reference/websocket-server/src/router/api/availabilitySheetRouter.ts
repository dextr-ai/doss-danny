import { Router } from 'express';
import { availabilitySheetController } from '../../controller/protected/availabilitySheetController';

const availabilitySheetRouter = Router();

availabilitySheetRouter.post('/read', availabilitySheetController.read);
availabilitySheetRouter.post('/write', availabilitySheetController.write);
availabilitySheetRouter.post(
  '/date-check',
  availabilitySheetController.dateCheck,
);

export default availabilitySheetRouter;
