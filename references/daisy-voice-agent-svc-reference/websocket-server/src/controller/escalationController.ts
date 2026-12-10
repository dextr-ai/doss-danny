import { Response } from 'express';
import { CustomRequest } from '../customheaderTypes/express';
import { EscalationStatus } from '../dtos/enum/EscalationStatus';
import {
  CALLER_ID_DIGITS,
  CALLER_ID_SESSION_TYPES,
  hasOpaqueCallerId,
} from '../dtos/enum/SessionType';
import { BadRequestError } from '../errors/BadRequestError';
import {
  businessInquirySmsService,
  BusinessInquirySmsService,
} from '../services/escalation/businessInquirySmsService';
import { EscalationService } from '../services/escalation/escalationService';
import {
  BusinessInquiryDetails,
  businessInquiryEscalationMessage,
} from '../services/messaging/messageTemplates';
import {
  getAssistantPhoneNumber,
  getCallerPhoneNumber,
  getCurrentSessionId,
} from '../utils/helper';
import logger from '../utils/logger';
import {
  createBusinessInquirySchema,
  createEscalationSchema,
} from '../validators/escalationSchema';
import { handleCoreApiErrorAndSendResponse } from './util/helper';

export class EscalationController {
  constructor(
    private escalationService: EscalationService,
    private businessInquirySms: Pick<
      BusinessInquirySmsService,
      'textStaff'
    > = businessInquirySmsService,
  ) {}

  public createEscalation = async (req: CustomRequest, res: Response) => {
    try {
      // Validate request body
      const { error, value } = createEscalationSchema.validate(req.body, {
        abortEarly: false,
        stripUnknown: true,
      });

      if (error) {
        logger.error(
          `Validation error in createEscalation: ${error.details.map((d) => d.message).join(', ')}`,
        );
        return res.status(400).json({
          error: 'Validation failed',
          details: error.details.map((d) => d.message),
        });
      }

      const { message, full_name } = value;
      const phoneNumber = getCallerPhoneNumber(req).trim();
      const sessionId = getCurrentSessionId(req);
      const assistantPhoneNumber = getAssistantPhoneNumber(req);

      // Check if we have at least one phone number
      if (!phoneNumber) {
        return res.status(400).json({
          error: 'Missing caller_phone_number',
        });
      }

      const result = await this.escalationService.handleEscalation(
        {
          phone_number: phoneNumber,
          full_name,
          message,
          session_id: sessionId,
          status: EscalationStatus.OPEN,
        },
        assistantPhoneNumber,
        req.sessionType,
      );
      res.status(201).json(result);
    } catch (err) {
      logger.error('Error creating escalation:', err);
      handleCoreApiErrorAndSendResponse(err, res);
    }
  };

  /**
   * The messages this caller left at the hotel in the last 7 days, newest
   * first (at most 3), so the agent can tell a repeat caller their message
   * is already with the team instead of taking or transferring it again.
   * Only a call's caller ID or an SMS sender is looked up; any other session
   * answers `{ has_recent_messages: false, reason: 'caller_id_unavailable' }`.
   */
  public getRecentMessages = async (req: CustomRequest, res: Response) => {
    try {
      const phoneNumber = getCallerPhoneNumber(req).trim();
      if (
        !CALLER_ID_SESSION_TYPES.includes(req.sessionType ?? '') ||
        !CALLER_ID_DIGITS.test(phoneNumber)
      ) {
        return res.status(200).json({
          has_recent_messages: false,
          reason: 'caller_id_unavailable',
        });
      }
      if (!req.hotelId) {
        throw new BadRequestError(
          'getRecentMessages: Unable to determine hotel',
        );
      }
      const result = await this.escalationService.getRecentMessagesForCaller(
        req.hotelId,
        phoneNumber,
        getCurrentSessionId(req),
      );
      res.status(200).json(result);
    } catch (err) {
      logger.error('Error reading recent escalations:', err);
      handleCoreApiErrorAndSendResponse(err, res);
    }
  };

  /**
   * A business inquiry (partnership, vendor, sponsorship, advertising): saved
   * and posted to the hotel's chat exactly like `createEscalation`, and also
   * texted to the hotel's staff numbers when
   * `call_forwarding_configuration.business_inquiry_sms` is on. The text is
   * sent alongside the escalation and never fails the request.
   */
  public createBusinessInquiry = async (req: CustomRequest, res: Response) => {
    try {
      const { error, value } = createBusinessInquirySchema.validate(req.body, {
        abortEarly: false,
        stripUnknown: true,
      });

      if (error) {
        logger.error(
          `Validation error in createBusinessInquiry: ${error.details.map((d) => d.message).join(', ')}`,
        );
        return res.status(400).json({
          error: 'Validation failed',
          details: error.details.map((d) => d.message),
        });
      }

      const phoneNumber = getCallerPhoneNumber(req).trim();
      const sessionId = getCurrentSessionId(req);
      const assistantPhoneNumber = getAssistantPhoneNumber(req);

      if (!phoneNumber) {
        return res.status(400).json({
          error: 'Missing caller_phone_number',
        });
      }

      // Without a number from the caller, the one they called from: never a
      // web chat or email id, or a hidden caller ID's short stand-in.
      const callerId =
        !hasOpaqueCallerId(req.sessionType) &&
        CALLER_ID_DIGITS.test(phoneNumber)
          ? `+${phoneNumber}`
          : undefined;
      const details: BusinessInquiryDetails = {
        callerName: value.full_name,
        company: value.company,
        callbackNumber: value.callback_number ?? callerId,
        reason: value.reason,
      };

      const staffTexted = this.businessInquirySms.textStaff(
        req.hotelId,
        details,
      );
      const escalation = await this.escalationService
        .handleEscalation(
          {
            phone_number: phoneNumber,
            full_name: value.full_name,
            message: businessInquiryEscalationMessage(details),
            session_id: sessionId,
            status: EscalationStatus.OPEN,
          },
          assistantPhoneNumber,
        )
        .finally(() => staffTexted);
      res.status(201).json({
        ...escalation,
        business_inquiry_sms: await staffTexted,
      });
    } catch (err) {
      logger.error('Error creating business inquiry:', err);
      handleCoreApiErrorAndSendResponse(err, res);
    }
  };
}
