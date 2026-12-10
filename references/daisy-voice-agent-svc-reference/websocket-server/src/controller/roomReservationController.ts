// controller for room reservation service

import { Request, Response } from 'express';
import {
  CloudbedsDoorCodeFailureReason,
  CloudbedsDoorCodeService,
  cloudbedsDoorCodeService as defaultCloudbedsDoorCodeService,
} from '../cloudbeds/services/doorCodeService';
import {
  CloudbedsGuestUpdateService,
  cloudbedsGuestUpdateService as defaultCloudbedsGuestUpdateService,
} from '../cloudbeds/services/guestUpdateService';
import config from '../config';
import { CustomRequest } from '../customheaderTypes/express';
import { UpdateCustomerDataBeforePayment } from '../dtos/Customer';
import { CancellationSource } from '../dtos/enum/CancellationSource';
import { ReservationLookupSource } from '../dtos/enum/ReservationLookupSource';
import { ReservationStatus } from '../dtos/enum/ReservationStatus';
import {
  CALLER_ID_DIGITS,
  CALLER_ID_SESSION_TYPES,
  SessionType,
  TEXT_SESSION_TYPES,
} from '../dtos/enum/SessionType';
import { BadRequestError } from '../errors/BadRequestError';
import { NoDataError } from '../errors/NoDataError';
import { withCodeReadOut } from '../lockbox/services/codeReadOut';
import {
  lockboxCodeService as defaultLockboxCodeService,
  LockboxCodeService,
} from '../lockbox/services/lockboxCodeService';
import { LockboxCodeResult } from '../lockbox/types';
import { Hotel } from '../models/Hotel';
import {
  AddGuestContactRequest,
  AddReservationNoteRequest,
  CancelReservationRequest,
  CheckGuestVerificationRequest,
  CreateMultiRoomReservationRequest,
  CreateRoomReservationRequest,
  GetDoorCodeRequest,
  GetLockboxCodeByNameRequest,
  GetLockboxCodeRequest,
  GetLoyalGuestRequest,
  GetReservationDetailsRequest,
  GetReservationStatusInWordsRequest,
  SendDoorCodeToGuestRequest,
  SendEmergencyPhoneAlertRequest,
  SendGuestVerificationRequest,
  SendInvoiceToGuestRequest,
  SendUrgentPhoneAlertRequest,
} from '../models/request/roomReservation';
import {
  remoteLockDoorCodeService as defaultRemoteLockDoorCodeService,
  RemoteLockDoorCodeService,
} from '../remotelock/services/doorCodeService';
import {
  CodeSmsService,
  codeSmsService as defaultCodeSmsService,
  doorCodeLines,
} from '../services/doorLock/codeSmsService';
import {
  doorCodeDeliveryService as defaultDoorCodeDeliveryService,
  DoorCodeDeliveryService,
} from '../services/doorLock/doorCodeDeliveryService';
import {
  guestVerificationService as defaultGuestVerificationService,
  GuestVerificationService,
} from '../services/doorLock/guestVerificationService';
import {
  invoiceDeliveryService as defaultInvoiceDeliveryService,
  InvoiceDeliveryService,
} from '../services/doorLock/invoiceDeliveryService';
import {
  emergencyPhoneAlertService as defaultEmergencyPhoneAlertService,
  EmergencyPhoneAlertService,
} from '../services/escalation/emergencyPhoneAlertService';
import {
  urgentAlertService as defaultUrgentAlertService,
  UrgentAlertService,
} from '../services/escalation/urgentAlertService';
import {
  loyalGuestService as defaultLoyalGuestService,
  LoyalGuestService,
} from '../services/guestLoyalty/loyalGuestService';
import { hotelService, HotelService } from '../services/hotel/hotelService';
import {
  hotelConfigurationService,
  HotelConfigurationService,
} from '../services/hotelConfiguration/hotelConfigurationService';
import roomReservationService, {
  RoomReservationService,
} from '../services/roomReservation/roomReservationService';
import { StayntouchReservationService } from '../stayntouch/services/reservationService';
import { PaymentProvider, PmsProvider } from '../types/enums';
import {
  DoorLockSourceOfTruth,
  GuestVerificationMethod,
} from '../types/hotelConfiguration';
import {
  getAssistantPhoneNumber,
  getCallerPhoneNumber,
  getCurrentSessionId,
  getSessionType,
} from '../utils/helper';
import { KpiStat, logKpi } from '../utils/kpiLogger';
import logger from '../utils/logger';
import {
  validateAddGuestContactRequestParams,
  validateAddReservationNoteRequestParams,
  validateCheckAvailabilityForModificationRequest,
  validateCheckGuestVerificationRequestParams,
  validateCheckSisterPropertyAvailabilityRequest,
  validateGetAllRatesForRoomTypeRequestParams,
  validateGetDoorCodeRequestParams,
  validateGetLockboxCodeByNameRequestParams,
  validateGetLockboxCodeRequestParams,
  validateGetLoyalGuestRequestParams,
  validateGetMultiRoomAvailabilityRequestParams,
  validateGetReservationDetailsRequestParams,
  validateGetSingleRoomAvailabilityRequestParams,
  validateModifyReservationRequest,
  validateMultiRoomReservationRequest,
  validateReservationStatusParams,
  validateRoomReservationRequest,
  validateSendDoorCodeToGuestRequestParams,
  validateSendEmergencyPhoneAlertRequestParams,
  validateSendGuestVerificationRequestParams,
  validateSendUrgentPhoneAlertRequestParams,
  validateWrittenConfirmationFields,
} from '../utils/validateReservationRequest';
import { validateAuthorizeNetCardTokenRequest } from '../validators/authorizeNetCardTokenSchema';
import {
  validateOperaCardTokenRequest,
  validateResNexusCardRequest,
} from '../validators/cardSubmissionSchema';
import { validateCloudbedsCardTokenRequest } from '../validators/cloudbedsCardTokenSchema';
import { validateSendInvoiceToGuestRequestParams } from '../validators/guestInvoiceSchema';
import { validateMewsCardTokenRequest } from '../validators/mewsCardTokenSchema';
import {
  reservationReviewBodySchema,
  reservationReviewQuerySchema,
} from '../validators/reservationReviewSchema';
import { sendOnboardingSmsSchema } from '../validators/reservationSchema';
import { validateShift4CardTokenRequest } from '../validators/shift4CardTokenSchema';
import {
  handleAgentErrorAndSendResponse,
  handleCoreApiErrorAndSendResponse,
} from './util/helper';
import { stripSensitiveConfigFromReservation } from './util/stripSensitiveConfigFields';

class RoomReservationController {
  constructor(
    private roomReservationService: RoomReservationService,
    private remoteLockDoorCodeService: RemoteLockDoorCodeService = defaultRemoteLockDoorCodeService,
    private hotelServiceInstance: HotelService = hotelService,
    private hotelConfigurationServiceInstance: HotelConfigurationService = hotelConfigurationService,
    private cloudbedsDoorCodeService: Pick<
      CloudbedsDoorCodeService,
      'getDoorCodes'
    > = defaultCloudbedsDoorCodeService,
    private lockboxCodeService: LockboxCodeService = defaultLockboxCodeService,
    private codeSmsService: Pick<
      CodeSmsService,
      'textCodesToCaller'
    > = defaultCodeSmsService,
    private guestVerificationService: Pick<
      GuestVerificationService,
      'sendCode' | 'checkCode' | 'verifiedReservationId'
    > = defaultGuestVerificationService,
    private emergencyPhoneAlertService: Pick<
      EmergencyPhoneAlertService,
      'alertManager'
    > = defaultEmergencyPhoneAlertService,
    private doorCodeDeliveryService: Pick<
      DoorCodeDeliveryService,
      'sendDoorCode'
    > = defaultDoorCodeDeliveryService,
    private guestUpdateService: Pick<
      CloudbedsGuestUpdateService,
      'addNote' | 'addGuestContact'
    > = defaultCloudbedsGuestUpdateService,
    private loyalGuestService: Pick<
      LoyalGuestService,
      'lookup'
    > = defaultLoyalGuestService,
    private invoiceDeliveryService: Pick<
      InvoiceDeliveryService,
      'sendInvoice'
    > = defaultInvoiceDeliveryService,
    private stayntouchServiceFactory: (
      hotelId: string,
    ) => Pick<StayntouchReservationService, 'resolveDoorCodes'> = (id) =>
      new StayntouchReservationService(id),
    private urgentAlertService: Pick<
      UrgentAlertService,
      'start'
    > = defaultUrgentAlertService,
  ) {}

  public async getSingleRoomAvailabilityInfo(
    req: CustomRequest,
    res: Response,
  ) {
    try {
      const getAvailabilityParams =
        validateGetSingleRoomAvailabilityRequestParams({
          ...req.body,
        });
      const phoneNumber = getCallerPhoneNumber(req);
      if (!phoneNumber) {
        throw new BadRequestError(
          'getSingleRoomAvailabilityInfo: Phone number is required',
        );
      }
      const assistantPhoneNumber = getAssistantPhoneNumber(req);
      if (!assistantPhoneNumber) {
        throw new BadRequestError(
          'getSingleRoomAvailabilityInfo: Assistant phone number is required',
        );
      }
      const availabilityInfo =
        await this.roomReservationService.getRoomAvailabilityWithQuote(
          getAvailabilityParams,
          phoneNumber,
          assistantPhoneNumber,
          getSessionType(req),
        );
      res.status(200).json(availabilityInfo);
    } catch (error) {
      if (error instanceof NoDataError) {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }
      logger.error(
        `Error in getSingleRoomAvailabilityInfo: ${JSON.stringify(error)}`,
      );
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  public async getSingleRoomAvailabilityInfoLite(
    req: CustomRequest,
    res: Response,
  ) {
    try {
      const getAvailabilityParams =
        validateGetSingleRoomAvailabilityRequestParams({
          ...req.body,
        });
      const phoneNumber = getCallerPhoneNumber(req);
      if (!phoneNumber) {
        throw new BadRequestError(
          'getSingleRoomAvailabilityInfoLite: Phone number is required',
        );
      }
      const assistantPhoneNumber = getAssistantPhoneNumber(req);
      if (!assistantPhoneNumber) {
        throw new BadRequestError(
          'getSingleRoomAvailabilityInfoLite: Assistant phone number is required',
        );
      }
      const availabilityInfo =
        await this.roomReservationService.getRoomAvailabilityWithQuoteLite(
          getAvailabilityParams,
          phoneNumber,
          assistantPhoneNumber,
          getSessionType(req),
        );
      res.status(200).json(availabilityInfo);
    } catch (error) {
      if (error instanceof NoDataError) {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }
      logger.error(
        `Error in getSingleRoomAvailabilityInfoLite: ${JSON.stringify(error)}`,
      );
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  public async getSingleRoomAvailabilityInfoLiteV2(
    req: CustomRequest,
    res: Response,
  ) {
    try {
      const getAvailabilityParams =
        validateGetSingleRoomAvailabilityRequestParams({
          ...req.body,
        });
      const phoneNumber = getCallerPhoneNumber(req);
      if (!phoneNumber) {
        throw new BadRequestError(
          'getSingleRoomAvailabilityInfoLiteV2: Phone number is required',
        );
      }
      const assistantPhoneNumber = getAssistantPhoneNumber(req);
      if (!assistantPhoneNumber) {
        throw new BadRequestError(
          'getSingleRoomAvailabilityInfoLiteV2: Assistant phone number is required',
        );
      }
      const availabilityInfo =
        await this.roomReservationService.getRoomAvailabilityWithQuoteLiteV2(
          getAvailabilityParams,
          phoneNumber,
          assistantPhoneNumber,
          getSessionType(req),
        );
      res.status(200).json(availabilityInfo);
    } catch (error) {
      if (error instanceof NoDataError) {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }
      logger.error(
        `Error in getSingleRoomAvailabilityInfoLiteV2: ${JSON.stringify(error)}`,
      );
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  public async checkSisterPropertyAvailability(
    req: CustomRequest,
    res: Response,
  ) {
    try {
      const params = validateCheckSisterPropertyAvailabilityRequest(req.body);
      const phoneNumber = getCallerPhoneNumber(req);
      if (!phoneNumber) {
        throw new BadRequestError(
          'checkSisterPropertyAvailability: Phone number is required',
        );
      }
      const assistantPhoneNumber = getAssistantPhoneNumber(req);
      if (!assistantPhoneNumber) {
        throw new BadRequestError(
          'checkSisterPropertyAvailability: Assistant phone number is required',
        );
      }
      const result =
        await this.roomReservationService.checkSisterPropertyAvailability(
          params,
          phoneNumber,
          assistantPhoneNumber,
        );
      res.status(200).json(result);
    } catch (error) {
      if (error instanceof NoDataError) {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }
      logger.error(
        `Error in checkSisterPropertyAvailability: ${JSON.stringify(error)}`,
      );
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  public async getAllRatesForRoomType(req: CustomRequest, res: Response) {
    try {
      const { availabilityParams, roomId } =
        validateGetAllRatesForRoomTypeRequestParams({
          ...req.body,
        });
      const phoneNumber = getCallerPhoneNumber(req);
      if (!phoneNumber) {
        throw new BadRequestError(
          'getAllRatesForRoomType: Phone number is required',
        );
      }
      const assistantPhoneNumber = getAssistantPhoneNumber(req);
      if (!assistantPhoneNumber) {
        throw new BadRequestError(
          'getAllRatesForRoomType: Assistant phone number is required',
        );
      }
      const rateInfo = await this.roomReservationService.getAllRatesForRoomType(
        availabilityParams,
        roomId,
        phoneNumber,
        assistantPhoneNumber,
        getSessionType(req),
      );
      res.status(200).json(rateInfo);
    } catch (error) {
      if (error instanceof NoDataError) {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }
      logger.error('Error in getAllRatesForRoomType', error);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  public async sendPaymentReminders(req: Request, res: Response) {
    try {
      const minAgeMinutes = config.PAYMENT_AGE_THRESHOLD;

      const result =
        await this.roomReservationService.sendPaymentReminders(minAgeMinutes);
      res.status(200).json({
        message: 'Payment reminders executed',
        min_age_minutes: minAgeMinutes,
        ...result,
      });
    } catch (error) {
      logger.error(`Error in sendPaymentReminders: ${error}`);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  public async getMultiRoomAvailabilityInfo(req: CustomRequest, res: Response) {
    try {
      const getAvailabilityParams =
        validateGetMultiRoomAvailabilityRequestParams({
          ...req.body,
        });
      const phoneNumber = getCallerPhoneNumber(req);
      if (!phoneNumber) {
        throw new BadRequestError(
          'getMultiRoomAvailabilityInfo: Phone number is required',
        );
      }
      const assistantPhoneNumber = getAssistantPhoneNumber(req);
      if (!assistantPhoneNumber) {
        throw new BadRequestError(
          'getMultiRoomAvailabilityInfo: Assistant phone number is required',
        );
      }
      const availabilityInfo =
        await this.roomReservationService.getMultiRoomAvailabilityWithQuote(
          getAvailabilityParams,
          phoneNumber,
          assistantPhoneNumber,
          getSessionType(req),
        );
      res.status(200).json(availabilityInfo);
    } catch (error) {
      if (error instanceof NoDataError) {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }
      logger.error(
        `Error in getMultiRoomAvailabilityInfo: ${JSON.stringify(error)}`,
      );
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  public async getMultiRoomAvailabilityInfoLite(
    req: CustomRequest,
    res: Response,
  ) {
    try {
      const getAvailabilityParams =
        validateGetMultiRoomAvailabilityRequestParams({
          ...req.body,
        });
      const phoneNumber = getCallerPhoneNumber(req);
      if (!phoneNumber) {
        throw new BadRequestError(
          'getMultiRoomAvailabilityInfoLite: Phone number is required',
        );
      }
      const assistantPhoneNumber = getAssistantPhoneNumber(req);
      if (!assistantPhoneNumber) {
        throw new BadRequestError(
          'getMultiRoomAvailabilityInfoLite: Assistant phone number is required',
        );
      }
      const availabilityInfo =
        await this.roomReservationService.getMultiRoomAvailabilityWithQuoteLite(
          getAvailabilityParams,
          phoneNumber,
          assistantPhoneNumber,
          getSessionType(req),
        );
      res.status(200).json(availabilityInfo);
    } catch (error) {
      if (error instanceof NoDataError) {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }
      logger.error(
        `Error in getMultiRoomAvailabilityInfoLite: ${JSON.stringify(error)}`,
      );
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  public async getMultiRoomAvailabilityInfoLiteV2(
    req: CustomRequest,
    res: Response,
  ) {
    try {
      const getAvailabilityParams =
        validateGetMultiRoomAvailabilityRequestParams({
          ...req.body,
        });
      const phoneNumber = getCallerPhoneNumber(req);
      if (!phoneNumber) {
        throw new BadRequestError(
          'getMultiRoomAvailabilityInfoLiteV2: Phone number is required',
        );
      }
      const assistantPhoneNumber = getAssistantPhoneNumber(req);
      if (!assistantPhoneNumber) {
        throw new BadRequestError(
          'getMultiRoomAvailabilityInfoLiteV2: Assistant phone number is required',
        );
      }
      const availabilityInfo =
        await this.roomReservationService.getMultiRoomAvailabilityWithQuoteLiteV2(
          getAvailabilityParams,
          phoneNumber,
          assistantPhoneNumber,
          getSessionType(req),
        );
      res.status(200).json(availabilityInfo);
    } catch (error) {
      if (error instanceof NoDataError) {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }
      logger.error(
        `Error in getMultiRoomAvailabilityInfoLiteV2: ${JSON.stringify(error)}`,
      );
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  protected async createSingleRoomReservation(
    req: CustomRequest<{}, {}, CreateRoomReservationRequest>,
    res: Response,
  ) {
    try {
      const validatedReservationParams = validateRoomReservationRequest({
        ...req.body,
      });

      const phoneNumber = getCallerPhoneNumber(req);
      if (!phoneNumber) {
        throw new BadRequestError(
          'createSingleRoomReservation: Phone number is required',
        );
      }
      const assistantPhoneNumber = getAssistantPhoneNumber(req);
      if (!assistantPhoneNumber) {
        throw new BadRequestError(
          'createSingleRoomReservation: Assistant phone number is required',
        );
      }
      const reservationInfo =
        await this.roomReservationService.createSingleRoomReservation(
          validatedReservationParams,
          phoneNumber,
          assistantPhoneNumber,
          getCurrentSessionId(req),
          getSessionType(req),
        );
      res.status(201).json(reservationInfo);
    } catch (error) {
      logger.error(`Error in createRoomReservation: ${error}`);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  protected async createMultiRoomReservation(
    req: CustomRequest<{}, {}, CreateMultiRoomReservationRequest>,
    res: Response,
  ) {
    try {
      const validatedReservationParams = validateMultiRoomReservationRequest({
        ...req.body,
      });

      const phoneNumber = getCallerPhoneNumber(req);
      const assistantPhoneNumber = getAssistantPhoneNumber(req);
      if (!phoneNumber) {
        throw new BadRequestError(
          'createMultiRoomReservation: Phone number is required',
        );
      }
      if (!assistantPhoneNumber) {
        throw new BadRequestError(
          'createMultiRoomReservation: Assistant phone number is required',
        );
      }
      const reservationInfo =
        await this.roomReservationService.createMultiRoomReservation(
          validatedReservationParams,
          phoneNumber,
          assistantPhoneNumber,
          getCurrentSessionId(req),
          getSessionType(req),
        );
      res.status(201).json(reservationInfo);
    } catch (error) {
      logger.error(`Error in createMultiRoomReservation: ${error}`);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  /**
   * Books an email guest's stay with no payment once they confirmed it in
   * writing (action CONFIRM_WITHOUT_PAYMENT on /reservation and
   * /multi-reservation).
   */
  protected async confirmReservationWithoutPayment(
    req: CustomRequest,
    res: Response,
    kind: 'single' | 'multi',
  ) {
    try {
      const { quotedTotal } = validateWrittenConfirmationFields(req.body);
      const phoneNumber = getCallerPhoneNumber(req);
      if (!phoneNumber) {
        throw new BadRequestError(
          'confirmReservationWithoutPayment: Phone number is required',
        );
      }
      const assistantPhoneNumber = getAssistantPhoneNumber(req);
      if (!assistantPhoneNumber) {
        throw new BadRequestError(
          'confirmReservationWithoutPayment: Assistant phone number is required',
        );
      }
      const result =
        await this.roomReservationService.confirmReservationWithoutPayment(
          kind === 'multi'
            ? {
                kind,
                reservation: validateMultiRoomReservationRequest(req.body),
                quotedTotal,
              }
            : {
                kind,
                reservation: validateRoomReservationRequest(req.body),
                quotedTotal,
              },
          phoneNumber,
          assistantPhoneNumber,
          getCurrentSessionId(req),
          getSessionType(req),
        );
      res.status(201).json(result);
    } catch (error) {
      logger.error(`Error in confirmReservationWithoutPayment: ${error}`);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  protected async getReservationDetails(
    req: CustomRequest<{}, {}, GetReservationDetailsRequest>,
    res: Response,
  ) {
    try {
      const phoneNumber = getCallerPhoneNumber(req);
      const assistantPhoneNumber = getAssistantPhoneNumber(req);
      const params = validateGetReservationDetailsRequestParams(
        req.body,
        phoneNumber,
        assistantPhoneNumber,
      );
      let bookingId = params?.booking_id;
      if (bookingId && bookingId.toUpperCase().startsWith('BK')) {
        bookingId = bookingId.toUpperCase();
      }
      const result = await this.roomReservationService.getReservationDetails(
        phoneNumber,
        assistantPhoneNumber,
        bookingId,
        params?.last_digits_phone_number,
        params?.guest_name,
        params?.check_out_date,
        params?.reservation_id_last_four,
      );
      res.status(200).json(result);
    } catch (error) {
      logger.error(`Error in getReservationDetails: ${error}`);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  public async getReservationStatusInWords(
    req: CustomRequest<{}, {}, GetReservationStatusInWordsRequest>,
    res: Response,
  ) {
    try {
      const validatedParams = validateReservationStatusParams(req.body);
      const assistantPhoneNumber = getAssistantPhoneNumber(req);
      const result =
        await this.roomReservationService.getReservationStatusInWordsAfterAdvancePayment(
          validatedParams.booking_id,
          assistantPhoneNumber,
        );
      res.status(200).json(result);
    } catch (error) {
      logger.error(
        `Error in getReservationStatusInWords: ${JSON.stringify(error)}`,
      );
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  /**
   * Resolves a guest's RemoteLock door PIN, looked up either by booking_id or
   * by guest_name + check_out_date. Matching lives in
   * `RemoteLockDoorCodeService`; this only resolves the caller's hotel, narrows
   * a name lookup to a single booking, and shapes the reservation rows for it.
   * Cloudbeds hotels with `door_lock_config.source_of_truth = daisy` are
   * answered from Cloudbeds instead (`CloudbedsDoorCodeService`), only for a
   * caller whose caller ID is on a stay covering today: the booking_id's, or
   * without one, the caller's stays found by the caller ID. With
   * `guest_verification = sms_code`, the caller ID isn't used: the stay is the
   * one this call passed the text-code check for (`verification_id`), and a
   * text session (SMS, web chat, email) never gets the code here
   * (`send_in_writing`): only `sendDoorCodeToGuest` sends it, to the guest's
   * own mobile or email. Its refusals are a 200 (`{ success: false, reason }`),
   * like the lockbox route's.
   */
  public async getDoorCode(
    req: CustomRequest<{}, {}, GetDoorCodeRequest>,
    res: Response,
  ) {
    try {
      const phoneNumber = getCallerPhoneNumber(req);
      const assistantPhoneNumber = getAssistantPhoneNumber(req);

      // getReservationDetails strips down to selectRequiredFields, which
      // drops hotel_id — read it off the request instead (already resolved
      // by the setSessionData middleware from assistant_phone_number).
      const hotelId = req.hotelId;
      if (!hotelId) {
        throw new BadRequestError('getDoorCode: Unable to determine hotel');
      }

      const hotel = await this.hotelServiceInstance.getHotelById(hotelId);
      const cloudbedsDoorLockConfig =
        hotel.pms_provider === PmsProvider.CLOUDBEDS
          ? (
              await this.hotelConfigurationServiceInstance.getHotelConfigurationByHotelId(
                hotel.id,
              )
            )?.door_lock_config
          : undefined;
      const fromCloudbeds =
        cloudbedsDoorLockConfig?.source_of_truth ===
        DoorLockSourceOfTruth.DAISY;
      const params = validateGetDoorCodeRequestParams(
        req.body,
        assistantPhoneNumber,
        { callerIdLookup: fromCloudbeds },
      );

      if (hotel.pms_provider === PmsProvider.STAYNTOUCH) {
        await this.respondWithStayntouchDoorCodes(
          res,
          hotel,
          params,
          phoneNumber,
          assistantPhoneNumber,
        );
        return;
      }

      if (fromCloudbeds) {
        const byTextCode =
          cloudbedsDoorLockConfig.guest_verification ===
          GuestVerificationMethod.SMS_CODE;
        if (
          byTextCode &&
          TEXT_SESSION_TYPES.includes(req.sessionType as SessionType)
        ) {
          // The conversation is kept, shown to staff and passed through the
          // text agent's model; the code goes to the guest's own contact.
          logger.info(
            'getDoorCode: a text session gets the door code only in writing',
            { hotelId: hotel.id, sessionType: req.sessionType },
          );
          res.status(200).json({
            success: false,
            reason: CloudbedsDoorCodeFailureReason.SEND_IN_WRITING,
          });
          return;
        }
        const result = await this.cloudbedsDoorCodeService.getDoorCodes(
          hotel,
          cloudbedsDoorLockConfig,
          byTextCode
            ? {
                // The text-code check stands in for the caller ID.
                callerPhone: '',
                verifiedReservationId:
                  await this.guestVerificationService.verifiedReservationId(
                    hotel.id,
                    req.sessionId,
                    typeof params.verification_id === 'string'
                      ? params.verification_id.trim() || undefined
                      : undefined,
                  ),
              }
            : {
                bookingId: params.booking_id,
                callerPhone: this.callerIdPhone(req),
              },
        );
        // With the text-code check the caller ID was never checked, so the
        // code isn't texted to it.
        if (!result.success || byTextCode) {
          res.status(200).json(result);
          return;
        }
        const smsSent = await this.codeSmsService.textCodesToCaller(
          hotel.id,
          req.sessionType === SessionType.CALL ? phoneNumber : undefined,
          doorCodeLines(result.door_codes),
        );
        res
          .status(200)
          .json(
            smsSent === undefined ? result : { ...result, sms_sent: smsSent },
          );
        return;
      }

      // The guest-name path goes straight to RemoteLock: the access guest
      // itself carries the name and the stay window, so there is nothing the
      // PMS lookup adds beyond a second source to disagree with.
      if (!params.booking_id) {
        const matches =
          await this.remoteLockDoorCodeService.resolveDoorCodesByGuestName(
            hotelId,
            params.guest_name as string,
            params.check_out_date as string,
          );
        res.status(200).json({ door_codes: matches });
        return;
      }

      const reservations =
        await this.roomReservationService.getReservationDetails(
          phoneNumber,
          assistantPhoneNumber,
          params.booking_id,
          undefined,
          params.guest_name,
          undefined,
          undefined,
          ReservationLookupSource.DOOR_CODE,
        );

      // // A booking_id resolves to exactly one booking already; only the
      // // guest-name path can pick up unrelated guests' reservations.
      // if (!params.booking_id) {
      //   const narrowed = narrowReservationsForDoorCode(
      //     reservations,
      //     params.check_out_date as string,
      //   );
      //   if (narrowed.status === 'no_match') {
      //     throw new NoDataError(
      //       'getDoorCode: no reservation matches that guest name and check-out date',
      //     );
      //   }
      //   if (narrowed.status === 'ambiguous') {
      //     logKpi({
      //       stat: KpiStat.RemoteLockDoorCodeGuestNameAmbiguous,
      //       value: 1,
      //       contextName: 'RoomReservationController.getDoorCode',
      //       clientId: assistantPhoneNumber,
      //     });
      //     throw new BadRequestError(
      //       'getDoorCode: several reservations match this guest name and check-out date — ask the guest for their booking ID',
      //     );
      //   }
      //   reservations = narrowed.reservations;
      // }

      const doorCodes = await this.remoteLockDoorCodeService.resolveDoorCodes(
        hotelId,
        reservations.map((reservation) => ({
          booking_id: reservation.booking_id,
          name: `${reservation.customer?.first_name ?? ''} ${
            reservation.customer?.last_name ?? ''
          }`.trim(),
          email: reservation.customer?.email,
          phone: reservation.customer?.phone_number,
          check_in: reservation.check_in,
          check_out: reservation.check_out,
        })),
      );

      res.status(200).json({ door_codes: doorCodes });
    } catch (error) {
      logger.error(`Error in getDoorCode: ${JSON.stringify(error)}`);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  /**
   * StayNTouch hotels read the PIN straight from the PMS, so only a booking_id
   * lookup is supported.
   */
  private async respondWithStayntouchDoorCodes(
    res: Response,
    hotel: Hotel,
    params: GetDoorCodeRequest,
    phoneNumber: string,
    assistantPhoneNumber: string,
  ) {
    if (!params.booking_id) {
      throw new BadRequestError(
        'getDoorCode: booking_id is required — ask the guest for their booking ID',
      );
    }

    const reservations =
      await this.roomReservationService.getReservationDetails(
        phoneNumber,
        assistantPhoneNumber,
        params.booking_id,
        undefined,
        undefined,
        undefined,
        undefined,
        ReservationLookupSource.DOOR_CODE,
      );

    // StayNTouch maps CHECKEDOUT to ACTIVE too, so also drop stays whose
    // check-out has passed — a departed guest must not get a PIN.
    const now = Date.now();
    const doorCodes = await this.stayntouchServiceFactory(
      hotel.id,
    ).resolveDoorCodes(
      hotel,
      reservations.filter(
        (reservation) =>
          reservation.status === ReservationStatus.ACTIVE &&
          !(
            reservation.check_out &&
            new Date(reservation.check_out).getTime() <= now
          ),
      ),
    );

    if (doorCodes.length === 0) {
      logKpi({
        stat: KpiStat.StayntouchDoorCodeNotFound,
        value: 1,
        contextName: 'RoomReservationController.getDoorCode',
        clientId: assistantPhoneNumber,
      });
      throw new NoDataError('Door code not found for this reservation');
    }

    logKpi({
      stat: KpiStat.StayntouchDoorCodeResolved,
      value: 1,
      contextName: 'RoomReservationController.getDoorCode',
      clientId: assistantPhoneNumber,
    });
    res.status(200).json({ door_codes: doorCodes });
  }

  /**
   * Gather's lockout identity check, for Cloudbeds hotels with
   * `door_lock_config.guest_verification = sms_code`: texts a one-time code
   * to the guest's mobile number on the reservation the agent found (or,
   * with `channel: email` and `door_lock_config.email_enabled`, emails it to
   * the guest email on it), once the caller's name is a guest on it
   * (`GuestVerificationService`). Every answer the agent can act on is a 200
   * (`{ success: false, reason }`).
   */
  public async sendGuestVerification(
    req: CustomRequest<{}, {}, SendGuestVerificationRequest>,
    res: Response,
  ) {
    try {
      const params = validateSendGuestVerificationRequestParams(req.body);
      const hotelId = req.hotelId;
      if (!hotelId) {
        throw new BadRequestError(
          'sendGuestVerification: Unable to determine hotel',
        );
      }
      const hotel = await this.hotelServiceInstance.getHotelById(hotelId);
      const configuration =
        hotel.pms_provider === PmsProvider.CLOUDBEDS
          ? await this.hotelConfigurationServiceInstance.getHotelConfigurationByHotelId(
              hotel.id,
            )
          : null;
      const result = await this.guestVerificationService.sendCode(
        hotel,
        configuration,
        {
          sessionId: getCurrentSessionId(req),
          sessionType: getSessionType(req),
          bookingId: params.booking_id,
          customerName: params.customer_name,
          channel: params.channel,
          purpose: params.purpose,
          requestedDestinationField: params.destination_field,
        },
      );
      res.status(200).json(result);
    } catch (error) {
      logger.error(`Error in sendGuestVerification: ${error}`);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  /**
   * After the caller passed the check on this call, sends the door code (or,
   * with `send: parking_link`, the hotel's parking registration link) in
   * writing to the guest's mobile number or email address on the
   * reservation, never to one the caller gives (`DoorCodeDeliveryService`).
   * The read-out stays `getDoorCode`. Every answer the agent can act on is a
   * 200 (`{ success: false, reason }`).
   */
  public async sendDoorCodeToGuest(
    req: CustomRequest<{}, {}, SendDoorCodeToGuestRequest>,
    res: Response,
  ) {
    try {
      const params = validateSendDoorCodeToGuestRequestParams(req.body);
      const hotelId = req.hotelId;
      if (!hotelId) {
        throw new BadRequestError(
          'sendDoorCodeToGuest: Unable to determine hotel',
        );
      }
      const hotel = await this.hotelServiceInstance.getHotelById(hotelId);
      const configuration =
        hotel.pms_provider === PmsProvider.CLOUDBEDS
          ? await this.hotelConfigurationServiceInstance.getHotelConfigurationByHotelId(
              hotel.id,
            )
          : null;
      const result = await this.doorCodeDeliveryService.sendDoorCode(
        hotel,
        configuration,
        {
          sessionId: getCurrentSessionId(req),
          sessionType: getSessionType(req),
          verificationId: params.verification_id,
          channel: params.channel,
          send: params.send,
          customerName: params.customer_name,
          requestedDestinationField: params.destination_field,
        },
      );
      res.status(200).json(result);
    } catch (error) {
      logger.error(`Error in sendDoorCodeToGuest: ${error}`);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  /**
   * After the caller passed the check (`purpose: invoice`) on this call,
   * emails the checked-out stay's Cloudbeds invoice to the email address on
   * the reservation, never to one the caller gives
   * (`InvoiceDeliveryService`). Every answer the agent can act on is a 200
   * (`{ success: false, reason }`).
   */
  public async sendInvoiceToGuest(
    req: CustomRequest<{}, {}, SendInvoiceToGuestRequest>,
    res: Response,
  ) {
    try {
      const params = validateSendInvoiceToGuestRequestParams(req.body);
      const hotelId = req.hotelId;
      if (!hotelId) {
        throw new BadRequestError(
          'sendInvoiceToGuest: Unable to determine hotel',
        );
      }
      const hotel = await this.hotelServiceInstance.getHotelById(hotelId);
      const configuration =
        hotel.pms_provider === PmsProvider.CLOUDBEDS
          ? await this.hotelConfigurationServiceInstance.getHotelConfigurationByHotelId(
              hotel.id,
            )
          : null;
      const result = await this.invoiceDeliveryService.sendInvoice(
        hotel,
        configuration,
        {
          sessionId: getCurrentSessionId(req),
          sessionType: getSessionType(req),
          verificationId: params.verification_id,
          requestedDestinationField: params.destination_field,
        },
      );
      res.status(200).json(result);
    } catch (error) {
      logger.error(`Error in sendInvoiceToGuest: ${error}`);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  /** Checks the code the caller read back against the one `sendGuestVerification` texted on this call. */
  public async checkGuestVerification(
    req: CustomRequest<{}, {}, CheckGuestVerificationRequest>,
    res: Response,
  ) {
    try {
      const params = validateCheckGuestVerificationRequestParams(req.body);
      const hotelId = req.hotelId;
      if (!hotelId) {
        throw new BadRequestError(
          'checkGuestVerification: Unable to determine hotel',
        );
      }
      const hotel = await this.hotelServiceInstance.getHotelById(hotelId);
      const configuration =
        hotel.pms_provider === PmsProvider.CLOUDBEDS
          ? await this.hotelConfigurationServiceInstance.getHotelConfigurationByHotelId(
              hotel.id,
            )
          : null;
      const result = await this.guestVerificationService.checkCode(
        hotel,
        configuration,
        {
          sessionId: getCurrentSessionId(req),
          sessionType: getSessionType(req),
          verificationId: params.verification_id,
          code: params.code,
        },
      );
      res.status(200).json(result);
    } catch (error) {
      logger.error(`Error in checkGuestVerification: ${error}`);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  /**
   * Adds a note for the front desk to the caller's reservation in the PMS
   * (Cloudbeds only), signed "<agent_name> (AI): ", once the caller's name
   * is a guest's on it (`CloudbedsGuestUpdateService.addNote`). Every answer
   * the agent can act on is a 200 (`{ success: false, reason }`).
   */
  public async addReservationNote(
    req: CustomRequest<{}, {}, AddReservationNoteRequest>,
    res: Response,
  ) {
    try {
      const params = validateAddReservationNoteRequestParams(req.body);
      const hotelId = req.hotelId;
      if (!hotelId) {
        throw new BadRequestError(
          'addReservationNote: Unable to determine hotel',
        );
      }
      const hotel = await this.hotelServiceInstance.getHotelById(hotelId);
      const result = await this.guestUpdateService.addNote(hotel, {
        sessionId: getCurrentSessionId(req),
        bookingId: params.booking_id,
        customerName: params.customer_name,
        note: params.note,
        agentName: params.agent_name,
      });
      res.status(200).json(result);
    } catch (error) {
      logger.error(`Error in addReservationNote: ${error}`);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  /**
   * Hands staff a phone number and/or email address the main guest gave, as
   * a note on their reservation in the PMS (Cloudbeds only); the guest's
   * profile is never changed (`CloudbedsGuestUpdateService.addGuestContact`).
   * With `use_caller_number`, the phone number is the one the caller is
   * calling or texting from. Every answer the agent can act on is a 200
   * (`{ success: false, reason }`).
   */
  public async addGuestContact(
    req: CustomRequest<{}, {}, AddGuestContactRequest>,
    res: Response,
  ) {
    try {
      const params = validateAddGuestContactRequestParams(req.body);
      const hotelId = req.hotelId;
      if (!hotelId) {
        throw new BadRequestError('addGuestContact: Unable to determine hotel');
      }
      const hotel = await this.hotelServiceInstance.getHotelById(hotelId);
      const result = await this.guestUpdateService.addGuestContact(hotel, {
        sessionId: getCurrentSessionId(req),
        bookingId: params.booking_id,
        customerName: params.customer_name,
        ...(params.use_caller_number
          ? {
              phone: this.callerIdPhone(req),
              phoneIsCallerId: true,
            }
          : { phone: params.phone }),
        email: params.email,
        agentName: params.agent_name,
      });
      res.status(200).json(result);
    } catch (error) {
      logger.error(`Error in addGuestContact: ${error}`);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  /**
   * `call_forwarding_configuration.emergency_phone_alert`: after the agent
   * has told a life-safety caller to dial 911 and posted the EMERGENCY
   * handoff, phones the manager on duty with a short spoken alert
   * (`EmergencyPhoneAlertService`). Every outcome is a 200 (`{ success,
   * alerted, reason? }`) and VAPI is given a few seconds at most, so the
   * guest's call is never held up or failed by it.
   */
  public async sendEmergencyPhoneAlert(
    req: CustomRequest<{}, {}, SendEmergencyPhoneAlertRequest>,
    res: Response,
  ) {
    try {
      const params = validateSendEmergencyPhoneAlertRequestParams(req.body);
      const hotelId = req.hotelId;
      if (!hotelId) {
        throw new BadRequestError(
          'sendEmergencyPhoneAlert: Unable to determine hotel',
        );
      }
      const hotel = await this.hotelServiceInstance.getHotelById(hotelId);
      const configuration =
        await this.hotelConfigurationServiceInstance.getHotelConfigurationByHotelId(
          hotel.id,
        );
      const result = await this.emergencyPhoneAlertService.alertManager(
        hotel,
        configuration,
        {
          sessionId: getCurrentSessionId(req),
          callerNumber: getCallerPhoneNumber(req),
          summary: params.summary,
        },
      );
      res.status(200).json(result);
    } catch (error) {
      logger.error(`Error in sendEmergencyPhoneAlert: ${error}`);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  /**
   * `call_forwarding_configuration.urgent_alert`: after the agent could not
   * hand an urgent problem (a lockout, a safety issue, a guest who can't get
   * in) to a person live, Daisy keeps phoning the manager on duty and the
   * backups, and texts them, until one confirms (`UrgentAlertService`). It
   * answers at once with `{ success, started, reason? }`; the calls run in
   * the background, so the guest's call is never held up.
   */
  public async sendUrgentPhoneAlert(
    req: CustomRequest<{}, {}, SendUrgentPhoneAlertRequest>,
    res: Response,
  ) {
    try {
      const params = validateSendUrgentPhoneAlertRequestParams(req.body);
      const hotelId = req.hotelId;
      if (!hotelId) {
        throw new BadRequestError(
          'sendUrgentPhoneAlert: Unable to determine hotel',
        );
      }
      const hotel = await this.hotelServiceInstance.getHotelById(hotelId);
      const configuration =
        await this.hotelConfigurationServiceInstance.getHotelConfigurationByHotelId(
          hotel.id,
        );
      const result = await this.urgentAlertService.start(hotel, configuration, {
        sessionId: getCurrentSessionId(req) ?? null,
        sessionType: params.session_type,
        callerNumber: getCallerPhoneNumber(req),
        summary: params.summary,
        guestName: params.guest_name,
        room: params.room,
        transferAttempted: params.transfer_attempted,
      });
      res.status(200).json(result);
    } catch (error) {
      logger.error(`Error in sendUrgentPhoneAlert: ${error}`);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  /**
   * `call_forwarding_configuration.loyal_guest`: how many times the caller's
   * own number has stayed at the hotel and its sister hotels, so the agent
   * can welcome a loyal guest back by first name, and, with
   * `include_last_stay` on a call, the room type of their most recent stay
   * here for "same room as last time" (`LoyalGuestService`). Only a call's full caller ID or a text's sender is
   * looked up, never a number the guest gives. Every outcome is a 200, and a
   * PMS failure or slow answer is `{ found: false }`.
   */
  public async getLoyalGuest(
    req: CustomRequest<{}, {}, GetLoyalGuestRequest>,
    res: Response,
  ) {
    try {
      const params = validateGetLoyalGuestRequestParams(req.body);
      const hotelId = req.hotelId;
      if (!hotelId) {
        throw new BadRequestError('getLoyalGuest: Unable to determine hotel');
      }
      const hotel = await this.hotelServiceInstance.getHotelById(hotelId);
      const configuration =
        await this.hotelConfigurationServiceInstance.getHotelConfigurationByHotelId(
          hotel.id,
        );
      const callerId = this.callerIdPhone(req);
      const result = await this.loyalGuestService.lookup(hotel, configuration, {
        callerNumber: CALLER_ID_DIGITS.test(callerId) ? callerId : undefined,
        // A text's sender is easier to fake than a call's caller ID: the
        // last stay is given on calls only.
        includeLastStay:
          params.include_last_stay && req.sessionType === SessionType.CALL,
      });
      res.status(200).json(result);
    } catch (error) {
      logger.error(`Error in getLoyalGuest: ${error}`);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  /**
   * Returns the lockbox number(s) and code(s) assigned to a late-arriving
   * guest's reservation, from the hotel's own lockbox log, after checking the
   * reservation and the caller on it in the hotel's PMS: the reservation the
   * agent found (`booking_id`) and the caller's name (`customer_name`), or,
   * without a booking id, tonight's reservations with the caller's phone
   * number (`booking_phone`, else the caller ID, plus `last_name` for a
   * number that isn't the caller ID). A lookup that finds nothing or is
   * refused is still a 200 (`{ success: false, reason }`), so the agent can
   * apologize and offer a transfer; only a malformed request is a 4xx.
   */
  public async getLockboxCode(
    req: CustomRequest<{}, {}, GetLockboxCodeRequest>,
    res: Response,
  ) {
    try {
      const params = validateGetLockboxCodeRequestParams(req.body);
      // Resolved by setSessionData from assistant_phone_number / business_id.
      const hotelId = req.hotelId;
      if (!hotelId) {
        throw new BadRequestError('getLockboxCode: Unable to determine hotel');
      }

      const result = await this.lockboxCodeService.getLockboxCode(
        hotelId,
        params.booking_id !== undefined
          ? {
              bookingId: params.booking_id,
              roomNumber: params.room_number,
              customerName: params.customer_name,
            }
          : {
              callerPhone: this.callerIdPhone(req),
              bookingPhone: params.booking_phone,
              lastName: params.last_name,
              roomNumber: params.room_number,
            },
      );
      await this.sendLockboxCodeResult(req, res, hotelId, result);
    } catch (error) {
      logger.error(`Error in getLockboxCode: ${error}`);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  /**
   * The lockbox code by name, for a caller the phone lookup didn't find:
   * Daisy finds the one of tonight's arrivals the name the booking is under
   * fits (a guest's first or last name), narrowed by the check-out date when
   * the caller gave it (`more_than_one_match` when the name fits several).
   * Nothing in the request comes from a reservation lookup, so the agent
   * never needs to see a guest's name. The same checks, refusals and code
   * text as `getLockboxCode`.
   */
  public async getLockboxCodeByName(
    req: CustomRequest<{}, {}, GetLockboxCodeByNameRequest>,
    res: Response,
  ) {
    try {
      const params = validateGetLockboxCodeByNameRequestParams(req.body);
      // Resolved by setSessionData from assistant_phone_number / business_id.
      const hotelId = req.hotelId;
      if (!hotelId) {
        throw new BadRequestError(
          'getLockboxCodeByName: Unable to determine hotel',
        );
      }

      const result = await this.lockboxCodeService.getLockboxCode(hotelId, {
        names: params.names,
        ...(params.caller_name ? { callerName: params.caller_name } : {}),
        checkOutDate: params.check_out_date,
        roomNumber: params.room_number,
      });
      await this.sendLockboxCodeResult(req, res, hotelId, result);
    } catch (error) {
      logger.error(`Error in getLockboxCodeByName: ${error}`);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  /**
   * The phone the caller holds: a call's caller ID or an SMS sender. Empty
   * for web chat and email, which send an id in its place.
   */
  private callerIdPhone(req: CustomRequest): string {
    return CALLER_ID_SESSION_TYPES.includes(req.sessionType ?? '')
      ? getCallerPhoneNumber(req)
      : '';
  }

  /**
   * A lockbox lookup's answer: a refusal as it is; boxes found, also texted
   * to a call's caller ID when the hotel has `door_lock_config.code_sms` on,
   * with `sms_sent` then.
   */
  private async sendLockboxCodeResult(
    req: CustomRequest,
    res: Response,
    hotelId: string,
    result: LockboxCodeResult,
  ) {
    if (!result.success) {
      res.status(200).json(result);
      return;
    }
    const smsSent = await this.codeSmsService.textCodesToCaller(
      hotelId,
      req.sessionType === SessionType.CALL
        ? getCallerPhoneNumber(req)
        : undefined,
      result.lockboxes.map((box) => ({
        room: box.room_number,
        lockbox: box.lockbox_number,
        code: box.code,
      })),
    );
    const withReadOut = withCodeReadOut(result);
    res
      .status(200)
      .json(
        smsSent === undefined
          ? withReadOut
          : { ...withReadOut, sms_sent: smsSent },
      );
  }

  // Should only be invoked only by the customer
  protected async cancelReservation(
    req: CustomRequest<{}, {}, CancelReservationRequest>,
    res: Response,
  ) {
    try {
      let booking_id = req.body?.booking_id;
      const reason = req.body?.reason;
      if (!booking_id) {
        throw new Error('Booking ID is required');
      }
      if (booking_id.trim().toUpperCase().startsWith('BK')) {
        booking_id = booking_id.trim().toUpperCase();
      }
      const assistantPhoneNumber = getAssistantPhoneNumber(req);
      const result = await this.roomReservationService.cancelReservation(
        booking_id,
        CancellationSource.CUSTOMER,
        assistantPhoneNumber,
        reason,
      );
      res.status(200).json({
        message: 'Reservation cancelled successfully',
        ...result,
        reservationCancelResult: stripSensitiveConfigFromReservation(
          result.reservationCancelResult,
        ),
      });
    } catch (error) {
      logger.error(`Error in cancelReservation: ${error}`);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  protected async modifyReservation(req: CustomRequest, res: Response) {
    try {
      const phoneNumber = getCallerPhoneNumber(req);
      if (!phoneNumber) {
        throw new BadRequestError(
          'modifyReservation: Phone number is required',
        );
      }
      const validatedRequest = validateModifyReservationRequest(
        req.body,
        phoneNumber,
      );
      const assistantPhoneNumber = getAssistantPhoneNumber(req);
      const result = await this.roomReservationService.modifyReservation(
        validatedRequest,
        phoneNumber,
        assistantPhoneNumber || undefined,
      );
      res.status(200).json(stripSensitiveConfigFromReservation(result));
    } catch (error) {
      logger.error(`Error in modifyReservation: ${error}`);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  protected async checkAvailabilityForModification(
    req: CustomRequest,
    res: Response,
  ) {
    try {
      const phoneNumber = getCallerPhoneNumber(req);
      if (!phoneNumber) {
        throw new BadRequestError(
          'checkAvailabilityForModification: Caller phone number is required',
        );
      }
      const validatedRequest = validateCheckAvailabilityForModificationRequest(
        req.body,
        phoneNumber,
      );
      if (validatedRequest.booking_id.trim().toUpperCase().startsWith('BK')) {
        validatedRequest.booking_id = validatedRequest.booking_id
          .trim()
          .toUpperCase();
      }
      const assistantPhoneNumber = getAssistantPhoneNumber(req);
      const result =
        await this.roomReservationService.checkAvailabilityForModification(
          validatedRequest,
          assistantPhoneNumber || undefined,
        );
      res.status(200).json(result);
    } catch (error) {
      logger.error(`Error in checkAvailabilityForModification: ${error}`);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  protected async checkAvailabilityForModificationLite(
    req: CustomRequest,
    res: Response,
  ) {
    try {
      const phoneNumber = getCallerPhoneNumber(req);
      if (!phoneNumber) {
        throw new BadRequestError(
          'checkAvailabilityForModificationLite: Caller phone number is required',
        );
      }
      const validatedRequest = validateCheckAvailabilityForModificationRequest(
        req.body,
        phoneNumber,
      );
      if (validatedRequest.booking_id.trim().toUpperCase().startsWith('BK')) {
        validatedRequest.booking_id = validatedRequest.booking_id
          .trim()
          .toUpperCase();
      }
      const assistantPhoneNumber = getAssistantPhoneNumber(req);
      const result =
        await this.roomReservationService.checkAvailabilityForModificationLite(
          validatedRequest,
          assistantPhoneNumber || undefined,
        );
      res.status(200).json(result);
    } catch (error) {
      logger.error(`Error in checkAvailabilityForModificationLite: ${error}`);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  public switchAvailabilityBasedOnBody(req: CustomRequest, res: Response) {
    const booking_id = req.body.booking_id;
    if (booking_id) {
      return this.checkAvailabilityForModification(req, res);
    }
    return this.getSingleRoomAvailabilityInfo(req, res);
  }

  public switchAvailabilityBasedOnBodyLite(req: CustomRequest, res: Response) {
    const booking_id = req.body.booking_id;
    if (booking_id) {
      return this.checkAvailabilityForModificationLite(req, res);
    }
    return this.getSingleRoomAvailabilityInfoLite(req, res);
  }

  public switchAvailabilityBasedOnBodyLiteV2(
    req: CustomRequest,
    res: Response,
  ) {
    const booking_id = req.body.booking_id;
    if (booking_id) {
      return this.checkAvailabilityForModificationLite(req, res);
    }
    return this.getSingleRoomAvailabilityInfoLiteV2(req, res);
  }

  public switchMultiRoomAvailabilityBasedOnBody(
    req: CustomRequest,
    res: Response,
  ) {
    return this.getMultiRoomAvailabilityInfo(req, res);
  }

  public switchMultiRoomAvailabilityBasedOnBodyLite(
    req: CustomRequest,
    res: Response,
  ) {
    return this.getMultiRoomAvailabilityInfoLite(req, res);
  }

  public switchMultiRoomAvailabilityBasedOnBodyLiteV2(
    req: CustomRequest,
    res: Response,
  ) {
    return this.getMultiRoomAvailabilityInfoLiteV2(req, res);
  }

  public switchReservationStatusBasedOnBody(req: CustomRequest, res: Response) {
    const action = req.body?.action;
    switch (action?.toLowerCase()) {
      case 'get':
        return this.getReservationStatusInWords(req, res);
      default:
        res.status(400).json({
          message: 'Invalid action specified',
        });
    }
  }

  public async getActiveDiscountByPhoneNumbers(
    req: CustomRequest,
    res: Response,
  ) {
    try {
      const phoneNumber = getCallerPhoneNumber(req);
      if (!phoneNumber) {
        throw new BadRequestError(
          'getActiveDiscountByPhoneNumbers: Phone number is required',
        );
      }
      const assistantPhoneNumber = getAssistantPhoneNumber(req);
      if (!assistantPhoneNumber) {
        throw new BadRequestError(
          'getActiveDiscountByPhoneNumbers: Assistant phone number is required',
        );
      }
      const result =
        await this.roomReservationService.getActiveDiscountByPhoneNumbers(
          phoneNumber,
          assistantPhoneNumber,
        );
      if (!result) {
        throw new NoDataError(
          `User with phone number ${phoneNumber} has no active discount`,
        );
      }
      res.status(200).json(result);
    } catch (error) {
      logger.error(`Error in getActiveDiscountByPhoneNumbers: ${error}`);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  public async getEscalationInstruction(req: CustomRequest, res: Response) {
    try {
      const assistantPhoneNumber = getAssistantPhoneNumber(req);
      if (!assistantPhoneNumber) {
        throw new BadRequestError(
          'getEscalationInstruction: Assistant phone number is required',
        );
      }
      const result =
        await this.roomReservationService.getEscalationInstructionMessage(
          assistantPhoneNumber,
        );
      res.status(200).json(result);
    } catch (error) {
      logger.error(`Error in getEscalationInstruction: ${error}`);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  public async cancelStaleReservationsAndPayments(req: Request, res: Response) {
    try {
      const cutoffMinutes = config.REVIEW_TIMEOUT;
      const emailCutoffMinutes = config.EMAIL_REVIEW_TIMEOUT;

      const [paymentResult, noPaymentResult] = await Promise.all([
        this.roomReservationService.cancelStaleReservationsAndPayments(
          cutoffMinutes,
          emailCutoffMinutes,
        ),
        this.roomReservationService.cancelStaleNoPaymentReservations(
          cutoffMinutes,
          emailCutoffMinutes,
        ),
      ]);

      res.status(200).json({
        message: 'Stale reservations cancellation executed',
        payment_flow: {
          cutoff_minutes: cutoffMinutes,
          email_cutoff_minutes: emailCutoffMinutes,
          ...paymentResult,
        },
        no_payment_flow: {
          cutoff_minutes: cutoffMinutes,
          email_cutoff_minutes: emailCutoffMinutes,
          ...noPaymentResult,
        },
      });
    } catch (error) {
      logger.error(`Error in cancelStalePayments: ${error}`);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  // Should only be invoked only by the system
  public async cancelReservationsForUnavailableRooms(
    req: Request,
    res: Response,
  ) {
    try {
      const result =
        await this.roomReservationService.cancelReservationsForUnavailableRooms(
          CancellationSource.SYSTEM,
        );
      res.status(200).json({
        message: 'Reservations for unavailable rooms cancelled',
        ...result,
      });
    } catch (error) {
      logger.error(`Error in cancelReservationsForUnavailableRooms: ${error}`);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  public async cleanupExpiredDiscounts(req: Request, res: Response) {
    try {
      const result =
        await this.roomReservationService.cleanupExpiredDiscounts();
      res.status(200).json({
        message: 'Expired discounts cleanup executed',
        ...result,
      });
    } catch (error) {
      logger.error(`Error in cleanupExpiredDiscounts: ${error}`);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  public switchReservationBasedOnAction(req: CustomRequest, res: Response) {
    const action = req.body.action;
    delete req.body.action; // Clean up the request body
    if (!action) {
      res.status(400).json({
        message: "'action' is required in the request body",
      });
      return;
    }

    switch (action) {
      case 'GET':
        return this.getReservationDetails(req, res);
      case 'POST':
        return this.createSingleRoomReservation(req, res);
      case 'CONFIRM_WITHOUT_PAYMENT':
        return this.confirmReservationWithoutPayment(req, res, 'single');
      case 'CANCEL':
        return this.cancelReservation(req, res);
      case 'UPDATE':
        return this.modifyReservation(req, res);
      default:
        res.status(400).json({
          message: 'Invalid action specified',
        });
    }
    return;
  }

  public switchMultiRoomReservationBasedOnAction(
    req: CustomRequest,
    res: Response,
  ) {
    const action = req.body.action;
    delete req.body.action; // Clean up the request body
    if (!action) {
      res.status(400).json({
        message: "'action' is required in the request body",
      });
      return;
    }

    switch (action) {
      case 'POST':
        return this.createMultiRoomReservation(req, res);
      case 'CONFIRM_WITHOUT_PAYMENT':
        return this.confirmReservationWithoutPayment(req, res, 'multi');
      default:
        res.status(400).json({
          message: 'Invalid action specified',
        });
    }
    return;
  }

  public async getReservationDetailsByReviewId(req: Request, res: Response) {
    try {
      const { reservation_review_id } = req.query as {
        reservation_review_id?: string;
      };
      if (!reservation_review_id || typeof reservation_review_id !== 'string') {
        throw new BadRequestError(
          'reservation_review_id query param is required',
        );
      }
      const result =
        await this.roomReservationService.getReservationDetailsByReviewId(
          reservation_review_id,
        );
      res.status(200).json(result);
    } catch (error) {
      logger.error(`Error in getReservationDetailsByReviewId: ${error}`);
      handleCoreApiErrorAndSendResponse(error, res);
    }
  }

  /**
   * Handles review page submission: updates customer details, then returns payment link (payment hotels)
   * or creates PMS reservation directly (no-payment hotels).
   * Passes validated body and device details (IP, browser, device_type) to the service, which uploads policy signature to S3 and saves on the customer.
   */
  public async submitReviewAndProcessReservation(req: Request, res: Response) {
    try {
      const { value: validatedQuery, error: queryError } =
        reservationReviewQuerySchema.validate(req.query, {
          abortEarly: false,
          stripUnknown: true,
        });
      if (queryError) {
        throw new BadRequestError(
          queryError.details.map((d) => d.message).join(', '),
        );
      }

      const { value: validatedBody, error: bodyError } =
        reservationReviewBodySchema.validate(req.body);
      if (bodyError) {
        throw new BadRequestError(
          bodyError.details.map((d) => d.message).join(', '),
        );
      }

      const {
        customer,
        address,
        billing_address,
        policy_signature: policySignatureRaw,
      } = validatedBody as {
        customer: {
          first_name: string;
          last_name: string;
          email: string;
          phone_number: string;
        };
        address: {
          state_or_province: string;
          postal_code: string;
          city: string;
          address_first_line: string;
          country: string;
        };
        billing_address: {
          state_or_province: string;
          postal_code: string;
          city: string;
          address_first_line: string;
          country: string;
        };
        policy_signature?: { image: string; contentType: string };
      };

      const customerDataToUpdate: UpdateCustomerDataBeforePayment = {
        first_name: customer.first_name,
        last_name: customer.last_name,
        email: customer.email,
        phone_number: customer.phone_number,
        address: {
          state_or_province: address.state_or_province,
          postal_code: address.postal_code,
          city: address.city,
          address_first_line: address.address_first_line,
          country: address.country,
        },
        ...(billing_address && {
          billing_address: {
            state_or_province: billing_address.state_or_province,
            postal_code: billing_address.postal_code,
            city: billing_address.city,
            address_first_line: billing_address.address_first_line,
            country: address.country,
          },
        }),
      };
      const result =
        await this.roomReservationService.submitReviewAndProcessReservation(
          customerDataToUpdate,
          validatedQuery.reservation_review_id,
          {
            request: req,
            ...(policySignatureRaw != null && {
              policy_signature: policySignatureRaw,
            }),
          },
        );
      res.status(200).json(result);
    } catch (error) {
      logger.error(
        `Error in submitReviewAndProcessReservation: ${JSON.stringify(error)}`,
      );
      handleCoreApiErrorAndSendResponse(error, res);
    }
  }

  public async getUnitGroups(req: CustomRequest, res: Response) {
    try {
      const assistantPhoneNumber = getAssistantPhoneNumber(req);
      if (!assistantPhoneNumber) {
        throw new BadRequestError(
          'getUnitGroups: Assistant phone number is required',
        );
      }
      const result =
        await this.roomReservationService.getUnitGroups(assistantPhoneNumber);
      res.status(200).json(result);
    } catch (error) {
      logger.error(`Error in getUnitGroups: ${JSON.stringify(error)}`);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  public async sendBookingLinkSMS(req: CustomRequest, res: Response) {
    try {
      const { booking_link } = req.body;

      if (!booking_link) {
        throw new BadRequestError(
          'sendBookingLinkSMS: booking_link is required',
        );
      }
      const callerPhoneNumber = getCallerPhoneNumber(req);
      const assistantPhoneNumber = getAssistantPhoneNumber(req);
      if (!assistantPhoneNumber) {
        throw new BadRequestError(
          'getUnitGroups: Assistant phone number is required',
        );
      }
      const sessionId = req.sessionId;

      await this.roomReservationService.sendBookingLinkSMS(
        booking_link,
        callerPhoneNumber,
        assistantPhoneNumber,
        sessionId!,
      );

      res.status(200).json({
        success: true,
        message: 'Booking link SMS sent successfully',
      });
    } catch (error) {
      logger.error(`Error in sendBookingLinkSMS: ${JSON.stringify(error)}`);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  public async sendSMS(req: CustomRequest, res: Response) {
    try {
      const { message } = req.body;

      if (!message) {
        throw new BadRequestError('sendSMS: message is required');
      }
      const callerPhoneNumber = getCallerPhoneNumber(req);
      if (!callerPhoneNumber) {
        throw new BadRequestError('sendSMS: Caller phone number is required');
      }
      const assistantPhoneNumber = getAssistantPhoneNumber(req);
      if (!assistantPhoneNumber) {
        throw new BadRequestError(
          'sendSMS: Assistant phone number is required',
        );
      }
      const sessionId = getCurrentSessionId(req);

      await this.roomReservationService.sendSMS(
        message,
        callerPhoneNumber,
        assistantPhoneNumber,
        sessionId,
      );

      res.status(200).json({
        success: true,
        message: 'SMS sent successfully',
      });
    } catch (error) {
      logger.error('Error in sendSMS', error);
      handleAgentErrorAndSendResponse(error, res);
    }
  }

  public async sendOnboardingSms(req: Request, res: Response) {
    try {
      // Validate request body with Joi
      const { error, value } = sendOnboardingSmsSchema.validate(req.body);
      if (error) {
        throw new BadRequestError(
          `sendOnboardingSms: ${error.details[0].message}`,
        );
      }

      const { days, timezones } = value;

      logger.info(
        `Starting onboarding SMS job for check-ins in ${days} day(s) for timezones ${timezones.join(', ')}`,
      );

      const results =
        await this.roomReservationService.sendOnboardingSmsForCheckIns(
          days,
          timezones,
        );

      const totalSent = results.reduce((sum, r) => sum + r.sms_sent, 0);
      const totalProcessed = results.reduce(
        (sum, r) => sum + r.reservations_processed,
        0,
      );
      const totalErrors = results.reduce((sum, r) => sum + r.errors.length, 0);

      res.status(200).json({
        message: 'Onboarding SMS job completed',
        days: days,
        summary: {
          hotels_processed: results.length,
          reservations_processed: totalProcessed,
          sms_sent: totalSent,
          errors: totalErrors,
        },
        details: results,
      });
    } catch (error) {
      logger.error(`Error in sendOnboardingSms: ${JSON.stringify(error)}`);
      handleCoreApiErrorAndSendResponse(error, res);
    }
  }

  /**
   * Handles Shift4 card token submission from frontend and processes initial deposit payment
   * Once payment is successful, creates reservations for the guest
   */
  public async submitShift4CardTokenAndCreateReservations(
    req: Request,
    res: Response,
  ) {
    try {
      // Validate request body
      const validatedData = validateShift4CardTokenRequest(req.body);

      logger.info('submitShift4CardToken: Processing Shift4 card token', {
        payment_id: validatedData.payment_id,
      });

      // Process card token and execute payment
      const result =
        await this.roomReservationService.processShift4InitialDepositAndCreateReservations(
          validatedData,
        );

      res.status(200).json(result);
    } catch (error) {
      logger.error(`Error in submitShift4CardToken: ${JSON.stringify(error)}`);
      handleCoreApiErrorAndSendResponse(error, res);
    }
  }

  /**
   * The request body carries a PAN. Nothing here may log `req.body` — see the
   * redaction rule in `middleware/requestLogger.ts`.
   */
  public async submitOperaCardTokenAndCreateReservations(
    req: Request,
    res: Response,
  ) {
    try {
      const validatedData = validateOperaCardTokenRequest(req.body);

      logger.info('submitOperaCardToken: Processing Opera card token', {
        reservation_review_id: validatedData.reservation_review_id,
      });

      const result =
        await this.roomReservationService.processOperaCardTokenAndCreateReservations(
          validatedData,
        );

      res.status(200).json(result);
    } catch (error) {
      logger.error('Error in submitOperaCardToken', error);
      handleCoreApiErrorAndSendResponse(error, res);
    }
  }

  /**
   * The request body carries a PAN and a CVV. Nothing here may log `req.body` —
   * see the redaction rule in `middleware/requestLogger.ts`.
   */
  public async submitResNexusCardAndCreateReservations(
    req: Request,
    res: Response,
  ) {
    try {
      const validatedData = validateResNexusCardRequest(req.body);

      logger.info('submitResNexusCard: Processing ResNexus card', {
        reservation_review_id: validatedData.reservation_review_id,
      });

      const result =
        await this.roomReservationService.processResNexusCardAndCreateReservations(
          validatedData,
        );

      res.status(200).json(result);
    } catch (error) {
      logger.error('Error in submitResNexusCard', error);
      handleCoreApiErrorAndSendResponse(error, res);
    }
  }

  public async submitMewsCardTokenAndCreateReservations(
    req: Request,
    res: Response,
  ) {
    try {
      const validatedData = validateMewsCardTokenRequest(req.body);

      logger.info('submitMewsCardToken: Processing Mews card token', {
        reservation_review_id: validatedData.reservation_review_id,
      });

      const result =
        await this.roomReservationService.processMewsPaymentAndCreateReservations(
          validatedData,
        );

      res.status(200).json(result);
    } catch (error) {
      logger.error('Error in submitMewsCardToken', error);
      handleCoreApiErrorAndSendResponse(error, res);
    }
  }

  public async submitCloudbedsCardTokenAndCreateReservations(
    req: Request,
    res: Response,
  ) {
    try {
      const validatedData = validateCloudbedsCardTokenRequest(req.body);

      logger.info(
        'submitCloudbedsCardToken: Processing Cloudbeds SDK card token',
        {
          reservation_review_id: validatedData.reservation_review_id,
        },
      );

      // Multi-room bookings become one Cloudbeds reservation with the card
      // attached once; single rooms are handed to
      // processCloudbedsPaymentAndCreateReservations from inside it.
      const result =
        await this.roomReservationService.processCloudbedsSubReservation(
          validatedData,
        );

      res.status(200).json(result);
    } catch (error) {
      logger.error('Error in submitCloudbedsCardToken', error);
      handleCoreApiErrorAndSendResponse(error, res);
    }
  }

  public async submitAuthorizeNetCardTokenAndCreateReservations(
    req: Request,
    res: Response,
  ) {
    try {
      const validatedData = validateAuthorizeNetCardTokenRequest(req.body);

      logger.info(
        'submitAuthorizeNetCardToken: Processing Authorize.Net nonce',
        { reservation_review_id: validatedData.reservation_review_id },
      );

      const result =
        await this.roomReservationService.processAuthorizeNetInitialDepositAndCreateReservations(
          validatedData,
        );

      res.status(200).json(result);
    } catch (error) {
      logger.error('Error in submitAuthorizeNetCardToken', error);
      handleCoreApiErrorAndSendResponse(error, res);
    }
  }

  /**
   * Processes due Shift4 auto-charges.
   */
  private async processShift4AutoCharges() {
    logger.info('processDueAutoCharges: Processing due Shift4 auto-charges');
    return this.roomReservationService.processDueAutoCharges(
      PaymentProvider.SHIFT4,
    );
  }

  /**
   * Processes due Mews auto-charges.
   */
  private async processMewsAutoCharges() {
    logger.info('processDueAutoCharges: Processing due Mews auto-charges');
    return this.roomReservationService.processDueAutoCharges(
      PaymentProvider.MEWS,
    );
  }

  private async processCloudbedsAutoCharges() {
    logger.info(
      'processDueAutoCharges: Processing due Cloudbeds SDK auto-charges',
    );
    return this.roomReservationService.processDueAutoCharges(
      PaymentProvider.CLOUDBEDS_SDK,
    );
  }

  /**
   * Processes due Authorize.Net auto-charges.
   */
  private async processAuthorizeNetAutoCharges() {
    logger.info(
      'processDueAutoCharges: Processing due Authorize.Net auto-charges',
    );
    return this.roomReservationService.processDueAutoCharges(
      PaymentProvider.AUTHORIZE_NET,
    );
  }

  /**
   * Processes due auto-charges for all payment providers concurrently.
   * Called by Lambda/EventBridge on its own schedule.
   */
  public async processAutoCharges(req: Request, res: Response) {
    try {
      logger.info(
        'processDueAutoCharges: Processing due auto-charges endpoint called',
      );

      const [shift4Result, mewsResult, cloudbedsResult, authnetResult] =
        await Promise.allSettled([
          this.processShift4AutoCharges(),
          this.processMewsAutoCharges(),
          this.processCloudbedsAutoCharges(),
          this.processAuthorizeNetAutoCharges(),
        ]);

      if (shift4Result.status === 'rejected') {
        logger.error(
          `Error processing due Shift4 auto-charges: ${shift4Result.reason}`,
        );
      }
      if (mewsResult.status === 'rejected') {
        logger.error(
          `Error processing due Mews auto-charges: ${mewsResult.reason}`,
        );
      }
      if (cloudbedsResult.status === 'rejected') {
        logger.error(
          `Error processing due Cloudbeds SDK auto-charges: ${cloudbedsResult.reason}`,
        );
      }
      if (authnetResult.status === 'rejected') {
        logger.error(
          `Error processing due Authorize.Net auto-charges: ${authnetResult.reason}`,
        );
      }

      res.status(200).json({
        shift4:
          shift4Result.status === 'fulfilled'
            ? shift4Result.value
            : { success: false, error: String(shift4Result.reason) },
        mews:
          mewsResult.status === 'fulfilled'
            ? mewsResult.value
            : { success: false, error: String(mewsResult.reason) },
        cloudbeds_sdk:
          cloudbedsResult.status === 'fulfilled'
            ? cloudbedsResult.value
            : { success: false, error: String(cloudbedsResult.reason) },
        authorizeNet:
          authnetResult.status === 'fulfilled'
            ? authnetResult.value
            : { success: false, error: String(authnetResult.reason) },
      });
    } catch (error) {
      logger.error(`Error processing due auto-charges: ${error}`);
      handleCoreApiErrorAndSendResponse(error, res);
    }
  }
}

const roomReservationController = () =>
  new RoomReservationController(roomReservationService);

export default roomReservationController;
export { RoomReservationController };
