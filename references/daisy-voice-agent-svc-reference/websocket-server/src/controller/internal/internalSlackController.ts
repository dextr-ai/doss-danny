import { Request, Response } from 'express';
import Joi from 'joi';
import { BadRequestError } from '../../errors/BadRequestError';
import { NoDataError } from '../../errors/NoDataError';
import { HotelRepository } from '../../repositories/HotelRepository';
import {
  SlackOAuthService,
  slackOAuthService,
} from '../../services/slack/slackOAuthService';
import logger from '../../utils/logger';
import { handleCoreApiErrorAndSendResponse } from '../util/helper';

const installLinkSchema = Joi.object({
  hotelId: Joi.string().required().trim(),
}).required();

export class InternalSlackController {
  constructor(
    private readonly oauth: SlackOAuthService = slackOAuthService,
    private readonly hotelRepository: Pick<
      HotelRepository,
      'findById'
    > = new HotelRepository(),
  ) {}

  /**
   * POST /internal/slack/install-link
   * Body: { hotelId }
   *
   * Creates the signed link a hotel's Slack admin opens to install the Daisy
   * bot. Only callers with the internal API key can create one, which is what
   * stops anyone from starting an install against an arbitrary hotel.
   */
  async createInstallLink(req: Request, res: Response): Promise<void> {
    try {
      const { error, value } = installLinkSchema.validate(req.body, {
        abortEarly: false,
        stripUnknown: true,
      });
      if (error) {
        throw new BadRequestError(
          error.details.map((detail) => detail.message).join('; '),
        );
      }

      const hotel = await this.hotelRepository.findById(value.hotelId);
      if (!hotel) {
        throw new NoDataError(`No hotel found with ID: ${value.hotelId}`);
      }

      const { url, expiresInHours } = this.oauth.buildInstallLink(hotel.id);
      logger.info(
        `InternalSlackController::createInstallLink - Install link created for hotel ${hotel.id}`,
      );
      res.status(200).json({
        url,
        expiresAt: new Date(
          Date.now() + expiresInHours * 60 * 60 * 1000,
        ).toISOString(),
      });
    } catch (error) {
      logger.error(
        `Error in InternalSlackController.createInstallLink: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      handleCoreApiErrorAndSendResponse(error, res);
    }
  }
}

export const internalSlackController = new InternalSlackController();
