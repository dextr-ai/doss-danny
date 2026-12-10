import dayjs from 'dayjs';
import timezone from 'dayjs/plugin/timezone';
import utc from 'dayjs/plugin/utc';
import {
  CloudbedsDoorCodeFailureReason,
  CloudbedsDoorCodeService,
  cloudbedsDoorCodeService,
  cloudbedsReservationById,
} from '../../cloudbeds/services/doorCodeService';
import cloudbedsReservationService, {
  CloudbedsReservationService,
} from '../../cloudbeds/services/reservationService';
import { DoorCodeSendContent } from '../../dtos/enum/DoorCodeSendContent';
import { GuestCodeChannel } from '../../dtos/enum/GuestCodeChannel';
import { GuestVerificationPurpose } from '../../dtos/enum/GuestVerificationPurpose';
import { Hotel } from '../../models/Hotel';
import { HotelConfiguration } from '../../models/HotelConfiguration';
import { KpiStat, KpiStatValue, logKpi } from '../../utils/kpiLogger';
import logger from '../../utils/logger';
import { maskEmail, maskPhone } from '../../utils/maskContact';
import { resolveOutboundSmsNumber } from '../../utils/outboundSmsNumber';
import { emailService, EmailService } from '../email/emailService';
import {
  CodeSmsLine,
  doorCodeEmailTemplate,
  parkingLinkEmailTemplate,
  parkingLinkSMSTemplate,
} from '../messaging/messageTemplates';
import smsService, {
  SMSNotificationService,
} from '../notification/smsNotificationService';
import {
  codeSmsInstructions,
  codeSmsService,
  CodeSmsService,
  doorCodeLines,
  hasSmsSetup,
} from './codeSmsService';
import {
  guestNamed,
  LogContext,
  readReservationInTime,
  sentInTime,
} from './guestContact';
import {
  channelRefusal,
  contactFor,
  GuestVerificationFailureReason,
  guestVerificationService,
  GuestVerificationService,
  sendFailedReason,
} from './guestVerificationService';
import { parkingRegistrationUrl, stayRefusalFor } from './verificationPurpose';

dayjs.extend(utc);
dayjs.extend(timezone);

const KPI_CONTEXT = 'DoorCodeDeliveryService.sendDoorCode';

/** Door-code sends per reservation, and per call, in any hour. */
export const DOOR_CODE_SENDS_PER_HOUR = 3;

/** The guest is waiting on the call, as for the check's code. */
const DOOR_CODE_SEND_TIMEOUT_MS = 5000;

const HOUR_MS = 60 * 60 * 1000;

export type DoorCodeDeliveryFailureReason =
  | GuestVerificationFailureReason
  | CloudbedsDoorCodeFailureReason;

export type DoorCodeDeliveryResult =
  | {
      success: true;
      channel: GuestCodeChannel;
      /** Where it went, masked (`l•••@laura2.com`, `•••1234`), so the agent can say so. */
      sent_to: string;
      /** Codes in the message: one per stay, which can list several rooms. 0 for the parking link. */
      door_codes_sent: number;
      /** Present with `send: parking_link`: the link went (it is never returned). */
      parking_link_sent?: true;
    }
  | { success: false; reason: DoorCodeDeliveryFailureReason };

export interface DoorCodeDeliveryRequest {
  sessionId: string;
  /** The session's type: calls, or text sessions the hotel lists (`checksInSession`). */
  sessionType: string;
  /** The check this call passed (`POST /daisy/guest-verification/check`). */
  verificationId: string;
  /** Default `sms`. `email` needs `door_lock_config.email_enabled`. */
  channel?: GuestCodeChannel;
  /** Default `door_code`. `parking_link`: the hotel's parking registration link instead. */
  send?: DoorCodeSendContent;
  /**
   * Optional: the caller's name. When it's a guest on the reservation, that
   * guest's contact is tried before the main guest's.
   */
  customerName?: string;
  /** A request field that tried to say where the code goes, if any: refused. */
  requestedDestinationField?: string;
}

/**
 * Sends the door code to the guest in writing, after the caller passed the
 * door-code check on this call (`door_lock_config.guest_verification =
 * sms_code`): by text to the mobile number on the Cloudbeds reservation, or
 * by email to the email address on it (`door_lock_config.email_enabled`).
 * Never to a contact the caller gives. The code is the one
 * `POST /daisy/reservation/door-code` reads out for the same check, under
 * the same status and date checks (`CloudbedsDoorCodeService`).
 *
 * In a text session (SMS, web chat, email; `checksInSession`) this is the
 * only way the door code reaches the guest: the read-out route answers
 * `send_in_writing` there, so the code never enters the conversation.
 *
 * At most {@link DOOR_CODE_SENDS_PER_HOUR} sends an hour per reservation and
 * per call, counted in this process. Results carry only a masked
 * destination, and the code is never returned or logged.
 */
export class DoorCodeDeliveryService {
  /** Send times (ms) per `stay:` / `call:` key, for the hourly limit. */
  private readonly recentSends = new Map<string, number[]>();

  constructor(
    private readonly verifications: Pick<
      GuestVerificationService,
      'verifiedReservationId'
    > = guestVerificationService,
    private readonly doorCodes: Pick<
      CloudbedsDoorCodeService,
      'getDoorCodes'
    > = cloudbedsDoorCodeService,
    private readonly cloudbeds: Pick<
      CloudbedsReservationService,
      'getReservationByIdOrThrow'
    > = cloudbedsReservationService,
    private readonly codeSms: Pick<
      CodeSmsService,
      'textCodes'
    > = codeSmsService,
    private readonly email: Pick<EmailService, 'sendEmail'> = emailService,
    private readonly now: () => Date = () => new Date(),
    private readonly sms: Pick<
      SMSNotificationService,
      'sendMessage'
    > = smsService,
  ) {}

  async sendDoorCode(
    hotel: Hotel,
    configuration: HotelConfiguration | null,
    request: DoorCodeDeliveryRequest,
  ): Promise<DoorCodeDeliveryResult> {
    const channel = request.channel ?? GuestCodeChannel.SMS;
    const context: LogContext = {
      hotelId: hotel.id,
      sessionId: request.sessionId,
      verificationId: request.verificationId,
      channel,
    };
    const doorLockConfig = configuration?.door_lock_config;
    const refusal = channelRefusal(
      configuration,
      request.sessionType,
      channel,
      request.requestedDestinationField,
      'DoorCodeDeliveryService',
      context,
    );
    if (refusal || !doorLockConfig) {
      return this.refuse(
        hotel,
        context,
        refusal ?? GuestVerificationFailureReason.NOT_ENABLED,
        request.send,
      );
    }
    const parkingUrl =
      request.send === DoorCodeSendContent.PARKING_LINK
        ? parkingRegistrationUrl(configuration)
        : null;
    if (request.send === DoorCodeSendContent.PARKING_LINK && !parkingUrl) {
      return this.refuse(
        hotel,
        context,
        GuestVerificationFailureReason.NO_PARKING_LINK,
        request.send,
      );
    }

    const reservationId = await this.verifications.verifiedReservationId(
      hotel.id,
      request.sessionId,
      request.verificationId,
    );
    if (!reservationId) {
      return this.refuse(
        hotel,
        context,
        CloudbedsDoorCodeFailureReason.NOT_VERIFIED,
        request.send,
      );
    }
    const stayContext = { ...context, reservationId };
    const now = this.now().getTime();
    const limitKeys = [
      `stay:${hotel.id}:${reservationId}`,
      `call:${hotel.id}:${request.sessionId}`,
    ];
    if (
      limitKeys.some(
        (key) =>
          this.sendsSince(key, now - HOUR_MS) >= DOOR_CODE_SENDS_PER_HOUR,
      )
    ) {
      return this.refuse(
        hotel,
        stayContext,
        GuestVerificationFailureReason.TOO_MANY_CODES,
        request.send,
      );
    }
    if (
      channel === GuestCodeChannel.SMS &&
      !hasSmsSetup(hotel, configuration)
    ) {
      logger.warn(
        'DoorCodeDeliveryService: no door code sent: the hotel has no SMS number or Twilio configuration',
        stayContext,
      );
      return this.fail(
        hotel,
        GuestVerificationFailureReason.SMS_FAILED,
        request.send,
      );
    }

    // The parking link reads no door code, so it applies the door code's stay rule itself.
    const [doorCodes, reservation] = await Promise.all([
      parkingUrl
        ? null
        : this.doorCodes.getDoorCodes(hotel, doorLockConfig, {
            callerPhone: '',
            verifiedReservationId: reservationId,
          }),
      readReservationInTime(
        () => cloudbedsReservationById(hotel, reservationId, this.cloudbeds),
        'DoorCodeDeliveryService',
        stayContext,
      ),
    ]);
    if (doorCodes && !doorCodes.success) {
      return doorCodes.reason ===
        CloudbedsDoorCodeFailureReason.RESERVATION_LOOKUP_FAILED
        ? this.fail(hotel, doorCodes.reason, request.send)
        : this.refuse(hotel, stayContext, doorCodes.reason, request.send);
    }
    if (reservation === 'failed') {
      return this.fail(
        hotel,
        GuestVerificationFailureReason.RESERVATION_LOOKUP_FAILED,
        request.send,
      );
    }
    if (!reservation) {
      return this.refuse(
        hotel,
        stayContext,
        GuestVerificationFailureReason.RESERVATION_NOT_FOUND,
        request.send,
      );
    }

    if (parkingUrl) {
      const today = dayjs(now).tz(hotel.timezone).format('YYYY-MM-DD');
      const stayRefusal = stayRefusalFor(
        GuestVerificationPurpose.DOOR_CODE,
        reservation,
        today,
      );
      if (stayRefusal)
        return this.refuse(hotel, stayContext, stayRefusal, request.send);
    }

    const guest = request.customerName
      ? guestNamed(reservation, request.customerName)
      : undefined;
    const contact = contactFor(channel, reservation, guest, hotel);
    if ('reason' in contact) {
      return this.refuse(hotel, stayContext, contact.reason, request.send);
    }
    const { recipient } = contact;

    // Counted before sending, as a failed text still counts for the check's codes.
    this.recordSend(limitKeys, now);
    if (parkingUrl) {
      return this.sendParkingLink(
        hotel,
        configuration,
        channel,
        recipient,
        parkingUrl,
        stayContext,
      );
    }
    const codes = doorCodeLines(doorCodes?.success ? doorCodes.door_codes : []);
    const sent =
      channel === GuestCodeChannel.EMAIL
        ? await this.emailCodes(
            hotel,
            configuration,
            recipient,
            codes,
            stayContext,
          )
        : await this.codeSms.textCodes(
            hotel,
            configuration,
            recipient,
            codes,
            DOOR_CODE_SEND_TIMEOUT_MS,
            stayContext,
          );
    if (!sent) return this.fail(hotel, sendFailedReason(channel), request.send);

    logger.info(
      "DoorCodeDeliveryService: door code sent to the guest's contact on the reservation",
      { ...stayContext, codeCount: codes.length },
    );
    this.emitKpi(KpiStat.DoorLockDoorCodeDeliverySent, hotel);
    return {
      success: true,
      channel,
      sent_to:
        channel === GuestCodeChannel.EMAIL
          ? maskEmail(recipient)
          : maskPhone(recipient),
      door_codes_sent: codes.length,
    };
  }

  /**
   * Texts or emails the parking registration link to the guest's contact on
   * the reservation. The link is never returned or logged.
   */
  private async sendParkingLink(
    hotel: Hotel,
    configuration: HotelConfiguration | null,
    channel: GuestCodeChannel,
    recipient: string,
    url: string,
    context: LogContext,
  ): Promise<DoorCodeDeliveryResult> {
    const senderNumber = resolveOutboundSmsNumber(hotel, configuration);
    const send =
      channel === GuestCodeChannel.EMAIL
        ? () =>
            this.email.sendEmail({
              to: recipient,
              fromName: hotel.name,
              ...parkingLinkEmailTemplate(hotel.name, url),
            })
        : () =>
            this.sms.sendMessage({
              recipient,
              content: {
                message: parkingLinkSMSTemplate(
                  hotel.name,
                  url,
                  configuration?.sms_agent_enabled === true,
                ),
                from: senderNumber,
                twilioConfiguration: configuration?.twilio_configuration,
              },
            });
    const sent = await sentInTime(
      channel,
      send,
      DOOR_CODE_SEND_TIMEOUT_MS,
      context,
      {
        timedOut:
          'DoorCodeDeliveryService: the parking link send did not answer in time, so the agent is told it was not sent',
        failed: 'DoorCodeDeliveryService: could not send the parking link',
      },
    );
    if (!sent) {
      return this.fail(
        hotel,
        sendFailedReason(channel),
        DoorCodeSendContent.PARKING_LINK,
      );
    }
    logger.info(
      "DoorCodeDeliveryService: parking link sent to the guest's contact on the reservation",
      context,
    );
    this.emitKpi(KpiStat.DoorLockParkingLinkDeliverySent, hotel);
    return {
      success: true,
      channel,
      sent_to:
        channel === GuestCodeChannel.EMAIL
          ? maskEmail(recipient)
          : maskPhone(recipient),
      door_codes_sent: 0,
      parking_link_sent: true,
    };
  }

  /** True once SES accepted the email in time. Never throws. */
  private emailCodes(
    hotel: Hotel,
    configuration: HotelConfiguration | null,
    recipient: string,
    codes: CodeSmsLine[],
    context: LogContext,
  ): Promise<boolean> {
    const message = doorCodeEmailTemplate(
      hotel.name,
      codes,
      codeSmsInstructions(configuration),
    );
    return sentInTime(
      GuestCodeChannel.EMAIL,
      () =>
        this.email.sendEmail({
          to: recipient,
          fromName: hotel.name,
          ...message,
        }),
      DOOR_CODE_SEND_TIMEOUT_MS,
      context,
      {
        timedOut:
          'DoorCodeDeliveryService: SES did not answer in time, so the agent is told the code was not emailed',
        failed: 'DoorCodeDeliveryService: could not email the door code',
      },
    );
  }

  private sendsSince(key: string, since: number): number {
    return (this.recentSends.get(key) ?? []).filter((at) => at > since).length;
  }

  /** Records a send under each key, and forgets sends older than an hour. */
  private recordSend(keys: string[], now: number): void {
    const since = now - HOUR_MS;
    for (const [key, times] of this.recentSends) {
      const recent = times.filter((at) => at > since);
      if (recent.length > 0) this.recentSends.set(key, recent);
      else this.recentSends.delete(key);
    }
    for (const key of keys) {
      this.recentSends.set(key, [...(this.recentSends.get(key) ?? []), now]);
    }
  }

  private refuse(
    hotel: Hotel,
    context: LogContext,
    reason: DoorCodeDeliveryFailureReason,
    send?: DoorCodeSendContent,
  ): DoorCodeDeliveryResult {
    const parking = send === DoorCodeSendContent.PARKING_LINK;
    logger.info(
      `DoorCodeDeliveryService: no ${parking ? 'parking link' : 'door code'} sent`,
      { ...context, reason },
    );
    this.emitKpi(
      parking
        ? KpiStat.DoorLockParkingLinkDeliveryRefused
        : KpiStat.DoorLockDoorCodeDeliveryRefused,
      hotel,
    );
    return { success: false, reason };
  }

  private fail(
    hotel: Hotel,
    reason: DoorCodeDeliveryFailureReason,
    send?: DoorCodeSendContent,
  ): DoorCodeDeliveryResult {
    this.emitKpi(
      send === DoorCodeSendContent.PARKING_LINK
        ? KpiStat.DoorLockParkingLinkDeliveryFailed
        : KpiStat.DoorLockDoorCodeDeliveryFailed,
      hotel,
    );
    return { success: false, reason };
  }

  private emitKpi(stat: KpiStatValue, hotel: Hotel): void {
    logKpi({
      stat,
      value: 1,
      contextName: KPI_CONTEXT,
      clientId: hotel.assistant_phone_number,
    });
  }
}

export const doorCodeDeliveryService = new DoorCodeDeliveryService();
