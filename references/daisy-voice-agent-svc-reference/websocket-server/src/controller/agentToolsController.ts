import { Request, Response } from 'express';
import {
  DateCheckInput,
  dateCheckService,
  DateCheckService,
} from '../services/agentTools/dateCheck/dateCheckService';
import logger from '../utils/logger';
import { dateCheckSchema } from '../validators/agentToolsSchema';

export class AgentToolsController {
  constructor(private dateChecks: DateCheckService = dateCheckService) {}

  /** POST /agent-tools/date-check — is this date (and time) bookable per the property's sheet? */
  dateCheck = async (req: Request, res: Response): Promise<void> => {
    const { error, value } = dateCheckSchema.validate(req.body, {
      abortEarly: false,
      stripUnknown: true,
    });
    if (error) {
      res.status(400).json({
        error: 'Validation failed',
        details: error.details.map((d) => d.message),
      });
      return;
    }
    try {
      res
        .status(200)
        .json(await this.dateChecks.check(value as DateCheckInput));
    } catch (err) {
      logger.error('AgentToolsController.dateCheck:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  };
}

export const agentToolsController = new AgentToolsController();
