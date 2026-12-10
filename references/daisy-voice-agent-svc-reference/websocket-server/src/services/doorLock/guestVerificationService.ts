import crypto from 'crypto';
import dayjs from 'dayjs';
import timezone from 'dayjs/plugin/timezone';
import utc from 'dayjs/plugin/utc';
import { cloudbedsReservationByAnyBookingId } from '../../cloudbeds/services/doorCodeService';
import cloudbedsReservationService, {
  CloudbedsReservationService,
} from '../../cloudbeds/services/reservationService';
import {
  CloudbedsGetReservationGuestEntry,
  CloudbedsGetReservationResponseData,
} from '../../cloudbeds/types';
import config from '../../config';
import { GuestCodeChannel } from '../../dtos/enum/GuestCodeChannel';
import { GuestVerificationPurpose } from '../../dtos/enum/GuestVerificationPurpose';
import { SessionType, TEXT_SESSION_TYPES } from '../../dtos/enum/SessionType';
import { GuestVerification } from '../../models/GuestVerification';
import { Hotel } from '../../models/Hotel';
import { HotelConfiguration } from '../../models/HotelConfiguration';
import { GuestVerificationRepository } from '../../repositories/GuestVerificationRepository';
import reservationRepository, {
  ReservationRepository,
} from '../../repositories/ReservationRepository';
import {
  DoorLockSourceOfTruth,
  GuestVerificationMethod,
} from '../../types/hotelConfiguration';
import { KpiStat, KpiStatValue, logKpi } from '../../utils/kpiLogger';
import logger from '../../utils/logger';
import { resolveOutboundSmsNumber } from '../../utils/outboundSmsNumber';
import { emailService, EmailService } from '../email/emailService';
import {
  guestVerificationEmailTemplate,
  guestVerificationSMSTemplate,
} from '../messaging/messageTemplates';
import smsService, {
  SMSNotificationService,
} from '../notification/smsNotificationService';
import { NotificationSMSContent } from '../notification/types';
import { hasSmsSetup } from './codeSmsService';
import {
  guestNamed,
  LogContext,
  readReservationInTime,
  reservationEmail,
  reservationMobile,
  sentInTime,
} from './guestContact';
import { GuestVerificationFailureReason } from './guestVerificationFailureReason';
import { stayRefusalFor } from './verificationPurpose';

dayjs.extend(utc);
dayjs.extend(timezone);

/** How long a texted code can be read back. */
export const VERIFICATION_CODE_VALID_MINUTES = 10;
/**
 * Wrong codes allowed per check before it fails (Gather: "the code is wrong
 * twice"). A new code on the same call for the same reservation keeps the
 * check's count.
 */
export const VERIFICATION_MAX_ATTEMPTS = 2;
/** Codes texted per reservation, and per call, in any hour. */
export const VERIFICATION_MAX_CODES_PER_HOUR = 3;
/** After a failed check, no new code on that call, or for that reservation, for at least this long. */
export const VERIFICATION_FAILED_LOCK_MINUTES = 60;
/** A passed check opens the door-code (or invoice) routes on its call for this long. */
export const VERIFIED_FOR_DOOR_CODE_MINUTES = 30;

/** The guest is waiting for the text, so Twilio gets a little longer than for a code text. */
const VERIFICATION_SMS_TIMEOUT_MS = 5000;
/** SES answers in well under a second; the guest is waiting, as for a text. */
const VERIFICATION_EMAIL_TIMEOUT_MS = 5000;

const CODE_DIGITS = 6;
/** Codes never start with 0, so a code a voice tool sends as a number keeps all 6 digits. */
const SMALLEST_CODE = 10 ** (CODE_DIGITS - 1);
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UNDASHED_UUID = /^[0-9a-f]{32}$/;

export { GuestVerificationFailureReason };

export type GuestVerificationSendResult =
  | {
      success: true;
      verification_id: string;
      expires_in_minutes: number;
      /** A code sent earlier on this call for this reservation no longer works. */
      replaces_earlier_code: boolean;
      /**
       * How the code went. Never where: the caller hasn't passed the check
       * yet, so not even a masked address or number is given.
       */
      channel: GuestCodeChannel;
    }
  | { success: false; reason: GuestVerificationFailureReason };

export type GuestVerificationCheckResult =
  | { success: true }
  | {
      success: false;
      reason: GuestVerificationFailureReason;
      attempts_left?: number;
    };

export interface GuestVerificationSendRequest {
  /** The call's session id: only this call can read the code back. */
  sessionId: string;
  /** The session's type: see {@link checksInSession}. */
  sessionType: string;
  /** The Cloudbeds reservation id, an OTA confirmation number, or Daisy's `BK…` id. */
  bookingId: string;
  /** The caller's own full name, which must be a guest on the reservation. */
  customerName: string;
  /** Default `sms`. `email` needs `door_lock_config.email_enabled`. */
  channel?: GuestCodeChannel;
  /**
   * Default `door_code`: the stay must be live and cover today. `invoice`:
   * it must have checked out. `verify`: it must not have checked out yet,
   * and the passed check opens no door code ({@link stayRefusalFor}).
   */
  purpose?: GuestVerificationPurpose;
  /**
   * The name of a request field that tried to say where the code goes
   * (`email`, `phone_number`, ...), if any: the request is refused.
   */
  requestedDestinationField?: string;
}

export interface GuestVerificationCheckRequest {
  sessionId: string;
  /** The session's type: see {@link checksInSession}. */
  sessionType: string;
  /**
   * What `sendCode` returned. Required: the session is found by caller
   * number, so two calls from one (spoofed) number share it, but only the
   * conversation that sent the code ever sees this id.
   */
  verificationId: string;
  /** The code as the caller read it back; anything but digits is ignored. */
  code: string;
}

/**
 * Whether the hotel checks door-code callers by text code. Read
 * defensively: the stored config can be written without the API's validator.
 */
export function usesGuestTextCodes(
  configuration: HotelConfiguration | null | undefined,
): boolean {
  const doorLockConfig = configuration?.door_lock_config;
  return (
    doorLockConfig?.source_of_truth === DoorLockSourceOfTruth.DAISY &&
    doorLockConfig.guest_verification === GuestVerificationMethod.SMS_CODE
  );
}

/**
 * Whether the door-code check may run in a session of this type: on a call,
 * always; in the text agent's conversations (SMS, web chat, email) only in
 * those the hotel lists in `door_lock_config.text_session_types`; in any
 * other session, never.
 */
export function checksInSession(
  configuration: HotelConfiguration | null | undefined,
  sessionType: string | null | undefined,
): boolean {
  if (sessionType === SessionType.CALL) return true;
  const listed = configuration?.door_lock_config?.text_session_types;
  return (
    TEXT_SESSION_TYPES.includes(sessionType as SessionType) &&
    Array.isArray(listed) &&
    listed.includes(sessionType as SessionType)
  );
}

/** Whether a hotel that checks callers by code may also email codes ({@link usesGuestTextCodes} too). */
export function emailsGuestCodes(
  configuration: HotelConfiguration | null | undefined,
): boolean {
  return configuration?.door_lock_config?.email_enabled === true;
}

/**
 * Why a request to send a code by `channel` is refused before anything is
 * read, or null: the hotel doesn't check callers by code
 * ({@link usesGuestTextCodes}) or not in this session
 * ({@link sessionRefusal}), the request named where the code goes (logged
 * under `source`, the service's name), or the hotel doesn't email codes
 * ({@link emailsGuestCodes}).
 */
export function channelRefusal(
  configuration: HotelConfiguration | null | undefined,
  sessionType: string,
  channel: GuestCodeChannel,
  requestedDestinationField: string | undefined,
  source: string,
  context: LogContext,
): GuestVerificationFailureReason | null {
  const notHere = sessionRefusal(configuration, sessionType, source, context);
  if (notHere) return notHere;
  if (requestedDestinationField) {
    logger.warn(`${source}: the request tried to say where the code goes`, {
      ...context,
      field: requestedDestinationField,
    });
    return GuestVerificationFailureReason.DESTINATION_NOT_ALLOWED;
  }
  if (channel === GuestCodeChannel.EMAIL && !emailsGuestCodes(configuration)) {
    return GuestVerificationFailureReason.CHANNEL_NOT_ENABLED;
  }
  return null;
}

/**
 * Why the door-code check is refused in this session, or null: the hotel
 * doesn't check callers by code ({@link usesGuestTextCodes}), or not in a
 * session of this type ({@link checksInSession}; logged under `source`).
 */
export function sessionRefusal(
  configuration: HotelConfiguration | null | undefined,
  sessionType: string,
  source: string,
  context: LogContext,
): GuestVerificationFailureReason | null {
  if (!usesGuestTextCodes(configuration)) {
    return GuestVerificationFailureReason.NOT_ENABLED;
  }
  if (!checksInSession(configuration, sessionType)) {
    logger.info(
      `${source}: the hotel doesn't run the door-code check in this kind of session`,
      { ...context, sessionType },
    );
    return GuestVerificationFailureReason.NOT_ENABLED;
  }
  return null;
}

/**
 * Where a code goes by `channel`: the email address
 * ({@link reservationEmail}) or mobile number ({@link reservationMobile}) on
 * the reservation, that guest's first; or why there is none.
 */
export function contactFor(
  channel: GuestCodeChannel,
  reservation: CloudbedsGetReservationResponseData,
  guest: CloudbedsGetReservationGuestEntry | undefined,
  hotel: Hotel,
): { recipient: string } | { reason: GuestVerificationFailureReason } {
  if (channel === GuestCodeChannel.EMAIL) {
    const recipient = reservationEmail(reservation, guest);
    return recipient
      ? { recipient }
      : { reason: GuestVerificationFailureReason.NO_EMAIL_ON_RESERVATION };
  }
  const recipient = reservationMobile(reservation, guest, hotel);
  return recipient
    ? { recipient }
    : { reason: GuestVerificationFailureReason.NO_MOBILE_ON_RESERVATION };
}

/** The reason for a text or email that wasn't sent. */
export function sendFailedReason(
  channel: GuestCodeChannel,
): GuestVerificationFailureReason {
  return channel === GuestCodeChannel.EMAIL
    ? GuestVerificationFailureReason.EMAIL_FAILED
    : GuestVerificationFailureReason.SMS_FAILED;
}

/**
 * Gather's lockout identity check, for Cloudbeds hotels with
 * `door_lock_config.guest_verification = sms_code`: Daisy texts a one-time
 * 6-digit code to the mobile number on the caller's reservation (never to a
 * number the caller gives), the caller reads it back, and two wrong codes
 * end the check, after which the manager on duty takes over. A passed check
 * lets that call's `POST /daisy/reservation/door-code` give the stay's door
 * code without the caller ID check ({@link verifiedReservationId}).
 *
 * With `purpose: verify` the same check only proves who is calling about a
 * stay that hasn't checked out (an upcoming booking included), for example
 * before a cancellation: the passed check is never read as a door code or
 * invoice check ({@link verifiedReservationId}).
 *
 * With `purpose: invoice` the same check is for a stay that has checked out
 * (`POST /daisy/guest-verification/send-invoice`): only the stay rule
 * changes ({@link stayRefusalFor}). Each route applies its own stay rule
 * again, so a check passed for an invoice never opens a door code.
 *
 * A check belongs to one call (session) and one reservation. A new code on
 * that call for that reservation replaces the earlier one and keeps its
 * count of wrong codes.
 *
 * With `channel: email` (hotels with `door_lock_config.email_enabled`), the
 * code goes to the guest email on the reservation instead, for a guest
 * whose phone can't get texts, under the same expiry, tries, limits and
 * replacement rules: a code is a code, whichever way it went.
 *
 * The text agent (SMS, web chat, email) runs the same check where the hotel
 * lists that session type in `door_lock_config.text_session_types`
 * ({@link checksInSession}): the guest types the code back in the
 * conversation instead of reading it out.
 *
 * Codes are stored only as an HMAC keyed from `ENCRYPTION_SECRET`, so
 * reading the table doesn't reveal them. Results never carry a phone number
 * or email address, and this service logs ids, counts and reasons only.
 */
export class GuestVerificationService {
  constructor(
    private readonly verifications: Pick<
      GuestVerificationRepository,
      | 'create'
      | 'findForHotel'
      | 'findUnverifiedSince'
      | 'countSentSince'
      | 'hasFailedSince'
      | 'addWrongAttempt'
      | 'markVerified'
      | 'expire'
      | 'expireOpenOlderThan'
    > = new GuestVerificationRepository(),
    private readonly reservations: Pick<
      ReservationRepository,
      'findReservationWithDetails'
    > = reservationRepository,
    private readonly cloudbeds: Pick<
      CloudbedsReservationService,
      'getReservationByIdOrThrow'
    > = cloudbedsReservationService,
    private readonly sms: Pick<
      SMSNotificationService,
      'sendMessage'
    > = smsService,
    private readonly now: () => Date = () => new Date(),
    private readonly secret: () => string = () => config.ENCRYPTION_SECRET,
    private readonly email: Pick<EmailService, 'sendEmail'> = emailService,
  ) {}

  /**
   * Texts (or emails) a new code for the reservation behind `bookingId`,
   * when the caller's name is a guest on it and the stay fits the check's
   * purpose (default: active and covering today; {@link stayRefusalFor}).
   * The name check comes first, so a caller who isn't on the
   * reservation learns nothing about its status, dates, contacts or earlier
   * checks.
   */
  async sendCode(
    hotel: Hotel,
    configuration: HotelConfiguration | null,
    request: GuestVerificationSendRequest,
  ): Promise<GuestVerificationSendResult> {
    const channel = request.channel ?? GuestCodeChannel.SMS;
    const purpose = request.purpose ?? GuestVerificationPurpose.DOOR_CODE;
    const context: LogContext = {
      hotelId: hotel.id,
      sessionId: request.sessionId,
      bookingId: request.bookingId,
      channel,
      purpose,
    };
    const refusal = channelRefusal(
      configuration,
      request.sessionType,
      channel,
      request.requestedDestinationField,
      'GuestVerificationService',
      context,
    );
    if (refusal) return this.refuseSend(hotel, context, refusal);
    const secret = this.secret();
    if (!secret) {
      logger.error(
        'GuestVerificationService: ENCRYPTION_SECRET is not set, so no code can be sent',
        context,
      );
      return this.failSend(hotel, GuestVerificationFailureReason.UNAVAILABLE);
    }

    const now = this.now();
    const hourAgo = new Date(now.getTime() - 60 * 60 * 1000);
    const lockedSince = failedLockStart(now);
    const onThisCall = { hotel_id: hotel.id, session_id: request.sessionId };
    if (
      await this.verifications.hasFailedSince(
        onThisCall,
        VERIFICATION_MAX_ATTEMPTS,
        lockedSince,
      )
    ) {
      return this.refuseSend(
        hotel,
        context,
        GuestVerificationFailureReason.VERIFICATION_FAILED,
      );
    }
    if (
      (await this.verifications.countSentSince(onThisCall, hourAgo)) >=
      VERIFICATION_MAX_CODES_PER_HOUR
    ) {
      return this.refuseSend(
        hotel,
        context,
        GuestVerificationFailureReason.TOO_MANY_CODES,
      );
    }

    const reservation = await readReservationInTime(
      () =>
        cloudbedsReservationByAnyBookingId(
          hotel,
          request.bookingId,
          this.reservations,
          this.cloudbeds,
        ),
      'GuestVerificationService',
      context,
    );
    if (reservation === 'failed') {
      return this.failSend(
        hotel,
        GuestVerificationFailureReason.RESERVATION_LOOKUP_FAILED,
      );
    }
    if (!reservation) {
      return this.refuseSend(
        hotel,
        context,
        GuestVerificationFailureReason.RESERVATION_NOT_FOUND,
      );
    }
    const reservationId = String(reservation.reservationID);
    const stayContext = { ...context, reservationId };

    const guest = guestNamed(reservation, request.customerName);
    if (!guest) {
      return this.refuseSend(
        hotel,
        stayContext,
        GuestVerificationFailureReason.GUEST_NOT_ON_RESERVATION,
      );
    }
    const today = dayjs(now).tz(hotel.timezone).format('YYYY-MM-DD');
    const stayRefusal = stayRefusalFor(purpose, reservation, today);
    if (stayRefusal) return this.refuseSend(hotel, stayContext, stayRefusal);
    const contact = contactFor(channel, reservation, guest, hotel);
    if ('reason' in contact) {
      return this.refuseSend(hotel, stayContext, contact.reason);
    }
    const { recipient } = contact;
    const forThisStay = { hotel_id: hotel.id, reservation_id: reservationId };
    // A call-back mustn't get fresh tries after a failed check.
    if (
      await this.verifications.hasFailedSince(
        forThisStay,
        VERIFICATION_MAX_ATTEMPTS,
        lockedSince,
      )
    ) {
      return this.refuseSend(
        hotel,
        stayContext,
        GuestVerificationFailureReason.VERIFICATION_FAILED,
      );
    }
    if (
      (await this.verifications.countSentSince(forThisStay, hourAgo)) >=
      VERIFICATION_MAX_CODES_PER_HOUR
    ) {
      return this.refuseSend(
        hotel,
        stayContext,
        GuestVerificationFailureReason.TOO_MANY_CODES,
      );
    }
    if (
      channel === GuestCodeChannel.SMS &&
      !hasSmsSetup(hotel, configuration)
    ) {
      logger.warn(
        'GuestVerificationService: no code sent: the hotel has no SMS number or Twilio configuration',
        stayContext,
      );
      return this.failSend(hotel, GuestVerificationFailureReason.SMS_FAILED);
    }

    // A new code on this call replaces the earlier ones and keeps their count of wrong codes.
    const earlier = await this.verifications.findUnverifiedSince(
      { ...onThisCall, reservation_id: reservationId },
      lockedSince,
    );
    const replaced = earlier.filter(
      (check) => new Date(check.expires_at).getTime() > now.getTime(),
    );
    const id = crypto.randomUUID();
    const code = String(crypto.randomInt(SMALLEST_CODE, 10 * SMALLEST_CODE));
    await this.verifications.create({
      id,
      hotel_id: hotel.id,
      session_id: request.sessionId,
      reservation_id: reservationId,
      purpose,
      code_hash: codeHash(secret, id, code),
      attempts: Math.max(0, ...earlier.map((check) => check.attempts)),
      expires_at: new Date(
        now.getTime() + VERIFICATION_CODE_VALID_MINUTES * 60 * 1000,
      ),
      created_at: now,
    });

    const verificationContext = { ...stayContext, verificationId: id };
    const sent = await this.sendCodeBy(
      channel,
      hotel,
      configuration,
      recipient,
      code,
      purpose,
      verificationContext,
    );
    if (!sent) {
      // A code that arrives late must not still work; an earlier code still does.
      await this.verifications.expire([id], now);
      return this.failSend(hotel, sendFailedReason(channel));
    }
    await this.verifications.expireOpenOlderThan(
      { ...onThisCall, reservation_id: reservationId },
      { id, created_at: now },
      now,
    );

    logger.info(
      channel === GuestCodeChannel.EMAIL
        ? 'GuestVerificationService: code emailed to the guest email on the reservation'
        : "GuestVerificationService: code texted to the guest's mobile on the reservation",
      { ...verificationContext, replacedCodes: replaced.length },
    );
    this.emitKpi(KpiStat.DoorLockGuestVerificationSent, hotel, 'sendCode');
    return {
      success: true,
      verification_id: id,
      expires_in_minutes: VERIFICATION_CODE_VALID_MINUTES,
      replaces_earlier_code: replaced.length > 0,
      channel,
    };
  }

  /** {@link emailCode} or {@link textCode}, by `channel`. Never throws. */
  private sendCodeBy(
    channel: GuestCodeChannel,
    hotel: Hotel,
    configuration: HotelConfiguration | null,
    recipient: string,
    code: string,
    purpose: GuestVerificationPurpose,
    context: LogContext,
  ): Promise<boolean> {
    return channel === GuestCodeChannel.EMAIL
      ? this.emailCode(hotel, recipient, code, purpose, context)
      : this.textCode(hotel, configuration, recipient, code, purpose, context);
  }

  /** True once Twilio accepted the text within {@link VERIFICATION_SMS_TIMEOUT_MS}. Never throws. */
  private textCode(
    hotel: Hotel,
    configuration: HotelConfiguration | null,
    recipient: string,
    code: string,
    purpose: GuestVerificationPurpose,
    context: LogContext,
  ): Promise<boolean> {
    const senderNumber = resolveOutboundSmsNumber(hotel, configuration);
    const content: NotificationSMSContent = {
      message: guestVerificationSMSTemplate(
        hotel.name,
        code,
        VERIFICATION_CODE_VALID_MINUTES,
        configuration?.sms_agent_enabled === true,
        purpose,
      ),
      from: senderNumber,
      twilioConfiguration: configuration?.twilio_configuration,
    };
    return sentInTime(
      GuestCodeChannel.SMS,
      () => this.sms.sendMessage({ recipient, content }),
      VERIFICATION_SMS_TIMEOUT_MS,
      context,
      {
        timedOut:
          'GuestVerificationService: Twilio did not answer in time, so the code is withdrawn',
        failed: 'GuestVerificationService: could not text the code',
      },
    );
  }

  /** True once SES accepted the email within {@link VERIFICATION_EMAIL_TIMEOUT_MS}. Never throws. */
  private emailCode(
    hotel: Hotel,
    recipient: string,
    code: string,
    purpose: GuestVerificationPurpose,
    context: LogContext,
  ): Promise<boolean> {
    const message = guestVerificationEmailTemplate(
      hotel.name,
      code,
      VERIFICATION_CODE_VALID_MINUTES,
      purpose,
    );
    return sentInTime(
      GuestCodeChannel.EMAIL,
      () =>
        this.email.sendEmail({
          to: recipient,
          fromName: hotel.name,
          ...message,
        }),
      VERIFICATION_EMAIL_TIMEOUT_MS,
      context,
      {
        timedOut:
          'GuestVerificationService: SES did not answer in time, so the code is withdrawn',
        failed: 'GuestVerificationService: could not email the code',
      },
    );
  }

  /** Checks the code the caller read back against the check `verificationId`, started on this call. */
  async checkCode(
    hotel: Hotel,
    configuration: HotelConfiguration | null,
    request: GuestVerificationCheckRequest,
  ): Promise<GuestVerificationCheckResult> {
    const context: LogContext = {
      hotelId: hotel.id,
      sessionId: request.sessionId,
      verificationId: request.verificationId,
    };
    const refusal = sessionRefusal(
      configuration,
      request.sessionType,
      'GuestVerificationService',
      context,
    );
    if (refusal) return this.failCheck(hotel, refusal);
    const secret = this.secret();
    if (!secret) {
      logger.error(
        'GuestVerificationService: ENCRYPTION_SECRET is not set, so no code can be checked',
        context,
      );
      this.emitKpi(KpiStat.DoorLockGuestVerificationFailed, hotel, 'checkCode');
      return {
        success: false,
        reason: GuestVerificationFailureReason.UNAVAILABLE,
      };
    }

    const verification = await this.checkOnThisCall(
      hotel.id,
      request.sessionId,
      request.verificationId,
    );
    if (!verification) {
      logger.warn(
        'GuestVerificationService: no such check was started on this call',
        context,
      );
      return this.failCheck(
        hotel,
        GuestVerificationFailureReason.VERIFICATION_NOT_FOUND,
      );
    }
    const checkContext = { ...context, verificationId: verification.id };
    if (verification.verified_at) return { success: true };
    if (verification.attempts >= VERIFICATION_MAX_ATTEMPTS) {
      return this.failCheck(
        hotel,
        GuestVerificationFailureReason.TOO_MANY_ATTEMPTS,
      );
    }
    const now = this.now();
    if (now.getTime() >= new Date(verification.expires_at).getTime()) {
      return this.failCheck(hotel, GuestVerificationFailureReason.EXPIRED);
    }

    const digits = request.code.replace(/\D/g, '');
    if (digits.length !== CODE_DIGITS) {
      // It can't be the code, so it doesn't use one of the tries.
      return {
        ...this.failCheck(
          hotel,
          GuestVerificationFailureReason.INCOMPLETE_CODE,
        ),
        attempts_left: VERIFICATION_MAX_ATTEMPTS - verification.attempts,
      };
    }
    if (
      sameHash(
        codeHash(secret, verification.id, digits),
        verification.code_hash,
      )
    ) {
      if (
        await this.verifications.markVerified(
          verification.id,
          now,
          VERIFICATION_MAX_ATTEMPTS,
        )
      ) {
        logger.info('GuestVerificationService: the caller passed the check', {
          ...checkContext,
          reservationId: verification.reservation_id,
        });
        this.emitKpi(
          KpiStat.DoorLockGuestVerificationPassed,
          hotel,
          'checkCode',
        );
        return { success: true };
      }
      // Another request on the same call got there first.
      const latest = await this.verifications.findForHotel(
        verification.id,
        hotel.id,
      );
      return latest?.verified_at
        ? { success: true }
        : this.failCheck(
            hotel,
            GuestVerificationFailureReason.TOO_MANY_ATTEMPTS,
          );
    }

    // The guest may read out an earlier text's code after a resend.
    const earlierCodes = await this.verifications.findUnverifiedSince(
      {
        hotel_id: hotel.id,
        session_id: verification.session_id,
        reservation_id: verification.reservation_id,
      },
      failedLockStart(now),
    );
    const otherText = earlierCodes.find(
      (other) =>
        other.id !== verification.id &&
        sameHash(codeHash(secret, other.id, digits), other.code_hash),
    );
    if (otherText) {
      const isEarlier = isOlderCheck(otherText, verification);
      return {
        ...this.failCheck(
          hotel,
          isEarlier
            ? GuestVerificationFailureReason.REPLACED_CODE
            : GuestVerificationFailureReason.WITHDRAWN_CODE,
        ),
        attempts_left: VERIFICATION_MAX_ATTEMPTS - verification.attempts,
      };
    }

    const counted = await this.verifications.addWrongAttempt(
      verification.id,
      VERIFICATION_MAX_ATTEMPTS,
    );
    const latest = counted
      ? await this.verifications.findForHotel(verification.id, hotel.id)
      : null;
    const attemptsLeft =
      VERIFICATION_MAX_ATTEMPTS -
      (latest?.attempts ?? VERIFICATION_MAX_ATTEMPTS);
    logger.warn('GuestVerificationService: the caller read back a wrong code', {
      ...checkContext,
      attemptsLeft: Math.max(attemptsLeft, 0),
    });
    if (attemptsLeft <= 0) {
      return this.failCheck(
        hotel,
        GuestVerificationFailureReason.TOO_MANY_ATTEMPTS,
      );
    }
    this.emitKpi(
      KpiStat.DoorLockGuestVerificationWrongCode,
      hotel,
      'checkCode',
    );
    return {
      success: false,
      reason: GuestVerificationFailureReason.WRONG_CODE,
      attempts_left: attemptsLeft,
    };
  }

  /**
   * The Cloudbeds reservation id the check `verificationId` passed for, when
   * it was started on this call and passed less than
   * {@link VERIFIED_FOR_DOOR_CODE_MINUTES} minutes ago; otherwise null. The
   * id is required: see {@link GuestVerificationCheckRequest.verificationId}.
   * Null for a `verify` check, which only proves the caller and opens
   * neither a door code nor an invoice.
   */
  async verifiedReservationId(
    hotelId: string,
    sessionId: string | undefined,
    verificationId: string | undefined,
  ): Promise<string | null> {
    if (!sessionId || !verificationId) return null;
    const verification = await this.checkOnThisCall(
      hotelId,
      sessionId,
      verificationId,
    );
    if (!verification?.verified_at) return null;
    if (verification.purpose === GuestVerificationPurpose.VERIFY) return null;
    const age =
      this.now().getTime() - new Date(verification.verified_at).getTime();
    return age <= VERIFIED_FOR_DOOR_CODE_MINUTES * 60 * 1000
      ? verification.reservation_id
      : null;
  }

  /** The check with that id, if it was started on this call. */
  private async checkOnThisCall(
    hotelId: string,
    sessionId: string,
    verificationId: string,
  ): Promise<GuestVerification | null> {
    const id = normalizedVerificationId(verificationId);
    if (!id) return null;
    const verification = await this.verifications.findForHotel(id, hotelId);
    return verification?.session_id === sessionId ? verification : null;
  }

  private refuseSend(
    hotel: Hotel,
    context: LogContext,
    reason: GuestVerificationFailureReason,
  ): GuestVerificationSendResult {
    logger.info('GuestVerificationService: no code sent', {
      ...context,
      reason,
    });
    this.emitKpi(KpiStat.DoorLockGuestVerificationRefused, hotel, 'sendCode');
    return { success: false, reason };
  }

  private failSend(
    hotel: Hotel,
    reason: GuestVerificationFailureReason,
  ): GuestVerificationSendResult {
    this.emitKpi(KpiStat.DoorLockGuestVerificationFailed, hotel, 'sendCode');
    return { success: false, reason };
  }

  private failCheck(
    hotel: Hotel,
    reason: GuestVerificationFailureReason,
  ): { success: false; reason: GuestVerificationFailureReason } {
    logger.info('GuestVerificationService: code not accepted', {
      hotelId: hotel.id,
      reason,
    });
    this.emitKpi(
      reason === GuestVerificationFailureReason.TOO_MANY_ATTEMPTS
        ? KpiStat.DoorLockGuestVerificationWrongCode
        : KpiStat.DoorLockGuestVerificationRefused,
      hotel,
      'checkCode',
    );
    return { success: false, reason };
  }

  private emitKpi(
    stat: KpiStatValue,
    hotel: Hotel,
    method: 'sendCode' | 'checkCode',
  ): void {
    logKpi({
      stat,
      value: 1,
      contextName: `GuestVerificationService.${method}`,
      clientId: hotel.assistant_phone_number,
    });
  }
}

/** Whether `a` was created before `b` (ids break a tie, as in {@link GuestVerificationRepository.expireOpenOlderThan}). */
function isOlderCheck(a: GuestVerification, b: GuestVerification): boolean {
  const left = new Date(a.created_at).getTime();
  const right = new Date(b.created_at).getTime();
  return left < right || (left === right && a.id < b.id);
}

/**
 * A check can fail up to {@link VERIFICATION_CODE_VALID_MINUTES} minutes
 * after its code was sent, so counting from the send keeps the lock at least
 * {@link VERIFICATION_FAILED_LOCK_MINUTES} minutes after the failure.
 */
function failedLockStart(now: Date): Date {
  return new Date(
    now.getTime() -
      (VERIFICATION_FAILED_LOCK_MINUTES + VERIFICATION_CODE_VALID_MINUTES) *
        60 *
        1000,
  );
}

/** The id as a lowercase, dashed UUID, read the way an agent may copy it (spaces, capitals, no dashes); null if it isn't one. */
function normalizedVerificationId(verificationId: string): string | null {
  const compact = verificationId.replace(/\s+/g, '').toLowerCase();
  const id = UNDASHED_UUID.test(compact)
    ? [
        compact.slice(0, 8),
        compact.slice(8, 12),
        compact.slice(12, 16),
        compact.slice(16, 20),
        compact.slice(20),
      ].join('-')
    : compact;
  return UUID_PATTERN.test(id) ? id : null;
}

function codeHash(secret: string, id: string, code: string): string {
  const key = crypto
    .createHash('sha256')
    .update(`guest-verification:${secret}`)
    .digest();
  return crypto.createHmac('sha256', key).update(`${id}:${code}`).digest('hex');
}

function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

export const guestVerificationService = new GuestVerificationService();
