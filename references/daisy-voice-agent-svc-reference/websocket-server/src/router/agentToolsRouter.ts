import { json, Router } from 'express';
import { agentToolsController } from '../controller/agentToolsController';

const agentToolsRouter = Router();
agentToolsRouter.use(json());

agentToolsRouter.post('/date-check', agentToolsController.dateCheck);

export default agentToolsRouter;
