import dayjs from 'dayjs';

import { EscalationStatus } from '../../dtos/enum/EscalationStatus';
import { SessionType } from '../../dtos/enum/SessionType';
import { Reservation as ReservationDTO } from '../../dtos/Reservation';
import { SessionMetadata } from '../../dtos/Session';
import { Session } from '../../models/Session';
import { EscalationRepository } from '../../repositories/EscalationRepository';
import { ReservationRepository } from '../../repositories/ReservationRepository';
import { SessionRepository } from '../../repositories/SessionRepository';
import { PaymentLinkExpiryNotificationConfig } from '../../types/hotelConfiguration';
import { formatDateYYYYMMDD } from '../../utils/helper';
import { KpiStat, logKpi } from '../../utils/kpiLogger';
import logger from '../../utils/logger';
import { EmailService } from '../email/emailService';
import type { EscalationService } from '../escalation/escalationService';

function parseMetadata(raw: unknown): SessionMetadata | null {
  if (!raw) return null;
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as SessionMetadata;
    } catch {
      return null;
    }
  }
  return raw as SessionMetadata;
}

const CHANNEL_NAMES: Partial<Record<string, string>> = {
  [SessionType.CALL]: 'phone call',
  [SessionType.SMS]: 'text message',
  [SessionType.CHAT]: 'web chat',
  [SessionType.WEB]: 'web chat',
  [SessionType.EMAIL]: 'email',
};

/**
 * The values that look like phone numbers, trimmed and without repeats. Web
 * chat and email reservations can hold a session or thread id instead.
 */
export function guestPhoneNumbers(
  ...candidates: (string | null | undefined)[]
): string[] {
  const phones = candidates
    .map((candidate) => candidate?.trim() ?? '')
    .filter((value) => {
      const digits = value.replace(/\D/g, '').length;
      return /^\+?[\d\s().-]+$/.test(value) && digits >= 7 && digits <= 15;
    });
  return [...new Set(phones)];
}

/**
 * The escalation text for a booking link that expired unpaid. The alert post
 * adds the guest's name and phone below it.
 */
export function expiredLinkEscalationMessage(args: {
  hotelName: string;
  roomTypes: string[];
  checkIn: Date | string;
  checkOut: Date | string;
  sessionType?: string;
}): string {
  const checkIn = dayjs(args.checkIn);
  const checkOut = dayjs(args.checkOut);
  const nights = checkOut.diff(checkIn, 'day');
  const rooms = [...new Set(args.roomTypes.filter(Boolean))];
  const channel = args.sessionType
    ? CHANNEL_NAMES[args.sessionType]
    : undefined;
  return [
    "Payment link expired: the guest didn't complete their booking.",
    `Hotel: ${args.hotelName}`,
    `Room: ${rooms.join(', ') || 'Not recorded'}`,
    `Dates: ${checkIn.format('ddd, MMM D, YYYY')} to ${checkOut.format('ddd, MMM D, YYYY')} (${nights} ${nights === 1 ? 'night' : 'nights'})`,
    ...(channel ? [`Link sent by: ${channel}`] : []),
    'Please follow up with the guest.',
  ].join('\n');
}

/** A multi-room booking's rooms share the part of `booking_id` before `_`. */
function bookingGroupId(bookingId: string | undefined): string {
  return (bookingId ?? '').split('_')[0];
}

function createdAtMs(reservation: ReservationDTO): number {
  return reservation.created_at
    ? new Date(reservation.created_at).getTime()
    : 0;
}

type Outcome = 'sent' | 'skipped' | 'error';

export interface PaymentLinkExpiryNotificationResult {
  sent: number;
  skipped: number;
  errors: number;
}

export class PaymentLinkExpiryNotificationService {
  constructor(
    private readonly sessionRepository: SessionRepository,
    private readonly escalationRepository: EscalationRepository,
    private readonly emailService: EmailService,
    private readonly reservationRepository: Pick<
      ReservationRepository,
      'hasActiveBookingForGuest' | 'hasNewerOpenReservationInSession'
    >,
    private readonly escalationService: Pick<
      EscalationService,
      'handleEscalation'
    >,
  ) {}

  /**
   * Tells each opted-in hotel about cancelled reservations whose booking link
   * expired unpaid, when no staff member took over (no transfer, no
   * escalation on that conversation):
   * - email: when the call's "payment link sent" output was true;
   * - escalation in the hotel's alerts chat: once per conversation, for the
   *   newest link, unless the guest booked anyway in that conversation or
   *   later from the same phone, or a newer link from it is still open.
   *
   * Errors are caught per-reservation and never block the caller.
   */
  async sendNotifications(
    reservations: ReservationDTO[],
  ): Promise<PaymentLinkExpiryNotificationResult> {
    let sent = 0;
    let skipped = 0;
    let errored = 0;
    const escalatedSessionIds = new Set<string>();
    // Checked once per conversation per sweep: this sweep's own escalation for
    // one room must not make the next room's conversation look taken over.
    const sessionsChecked = new Map<string, Session | null>();
    const newestFirst = [...reservations].sort(
      (a, b) => createdAtMs(b) - createdAtMs(a),
    );

    for (const reservation of newestFirst) {
      const outcomes: Outcome[] = [];
      try {
        const config =
          reservation.hotel_configuration?.payment_link_expiry_notification;
        const key = reservation.session_id ?? '';
        const session = sessionsChecked.has(key)
          ? sessionsChecked.get(key)!
          : await this.unattendedSession(reservation, config);
        if (key) sessionsChecked.set(key, session);
        if (!config || !session) {
          skipped++;
          continue;
        }

        if (config.recipient_email) {
          const metadata = parseMetadata(session.metadata);
          outcomes.push(
            metadata?.payment_link_sent
              ? await this.sendEmail(reservation, config)
              : 'skipped',
          );
        }
        if (config.send_escalation && !escalatedSessionIds.has(session.id)) {
          escalatedSessionIds.add(session.id);
          outcomes.push(
            await this.sendEscalation(reservation, session, newestFirst),
          );
        }
      } catch (err) {
        logger.error(
          `PaymentLinkExpiryNotificationService: Failed for reservation ${reservation.id}: ${err}`,
        );
        errored++;
        continue;
      }

      if (outcomes.includes('error')) errored++;
      else if (outcomes.includes('sent')) sent++;
      else skipped++;
    }

    return { sent, skipped, errors: errored };
  }

  /**
   * The reservation's conversation, when the hotel opted in and no staff
   * member took it over (the call wasn't transferred, no escalation exists).
   */
  private async unattendedSession(
    reservation: ReservationDTO,
    config: PaymentLinkExpiryNotificationConfig | null | undefined,
  ): Promise<Session | null> {
    if (!config?.enabled) return null;
    if (!config.recipient_email && !config.send_escalation) return null;
    if (!reservation.session_id) return null;

    const session = await this.sessionRepository.findSessionById(
      reservation.session_id,
    );
    if (!session) return null;

    if (parseMetadata(session.metadata)?.call_forwarded === true) return null;

    const escalations =
      await this.escalationRepository.findEscalationBySessionId(session.id);
    if (escalations && escalations.length > 0) return null;

    return session;
  }

  private async sendEmail(
    reservation: ReservationDTO,
    config: PaymentLinkExpiryNotificationConfig,
  ): Promise<Outcome> {
    try {
      const hotel = reservation.hotel;
      const customer = reservation.customer;
      const guestName =
        `${customer.first_name || ''} ${customer.last_name || ''}`.trim() ||
        'Guest';
      const hotelName = hotel?.name || 'Hotel';
      const guestPhone =
        reservation.phone_number || customer.phone_number || '';
      const checkIn = formatDateYYYYMMDD(new Date(reservation.check_in));
      const checkOut = formatDateYYYYMMDD(new Date(reservation.check_out));

      await this.emailService.sendTemplatedEmail({
        to: config.recipient_email!,
        templateName: 'generic-email',
        subject: `Payment Link Expired — ${guestName} at ${hotelName}`,
        variables: {
          heading: 'Payment Link Expired',
          headerColor: '#e74c3c',
          greeting: `Dear ${hotelName} Team,`,
          bodyText:
            `A payment link issued to a guest at ${hotelName} has expired without the guest completing the payment. ` +
            `The call ended without being transferred to a staff member. Please find the reservation details below.`,
          detailRows: {
            Property: hotelName,
            'Guest Name': guestName,
            Phone: guestPhone,
            'Room Type': reservation.room_type || 'N/A',
            'Check-in': checkIn,
            'Check-out': checkOut,
          },
          closingText:
            'You may want to follow up with the guest to assist with their reservation.',
          signoff: 'Best regards,',
          signoffName: 'Dextr AI',
          footerText: 'This is an automated notification from Dextr AI.',
        },
        cc: config.cc_emails,
      });

      logKpi({
        stat: KpiStat.PaymentLinkExpiryEmailSent,
        value: 1,
        contextName: 'PaymentLinkExpiryNotificationService.sendNotifications',
        clientId: reservation.hotel_id,
      });
      return 'sent';
    } catch (err) {
      logger.error(
        `PaymentLinkExpiryNotificationService: Email failed for reservation ${reservation.id}: ${err}`,
      );
      logKpi({
        stat: KpiStat.PaymentLinkExpiryEmailFailed,
        value: 1,
        contextName: 'PaymentLinkExpiryNotificationService.sendNotifications',
        clientId: reservation.hotel_id,
      });
      return 'error';
    }
  }

  /**
   * Posts the expired link as an escalation in the hotel's alerts chat.
   * `batch` holds the sweep's other reservations, so every room of a
   * multi-room booking is listed in one alert.
   */
  private async sendEscalation(
    reservation: ReservationDTO,
    session: Session,
    batch: ReservationDTO[],
  ): Promise<Outcome> {
    try {
      const customer = reservation.customer;
      const phoneNumbers = guestPhoneNumbers(
        reservation.phone_number,
        customer?.phone_number,
      );
      const createdAt = new Date(createdAtMs(reservation));
      const bookedAnyway =
        await this.reservationRepository.hasActiveBookingForGuest({
          hotelId: reservation.hotel_id,
          sessionId: session.id,
          phoneNumbers,
          since: createdAt,
        });
      // A newer link from the same conversation is still open: alert when it expires.
      const newerLinkOpen =
        await this.reservationRepository.hasNewerOpenReservationInSession(
          session.id,
          createdAt,
        );
      if (bookedAnyway || newerLinkOpen) return 'skipped';

      const assistantPhoneNumber = reservation.hotel?.assistant_phone_number;
      if (!assistantPhoneNumber) {
        throw new Error(
          `hotel ${reservation.hotel_id} has no assistant number`,
        );
      }

      const group = bookingGroupId(reservation.booking_id);
      const roomTypes = batch
        .filter(
          (other) =>
            other.session_id === session.id &&
            bookingGroupId(other.booking_id) === group,
        )
        .map((other) => other.room_type);

      await this.escalationService.handleEscalation(
        {
          full_name:
            `${customer?.first_name || ''} ${customer?.last_name || ''}`.trim() ||
            'Guest',
          phone_number: phoneNumbers[0] ?? '',
          message: expiredLinkEscalationMessage({
            hotelName: reservation.hotel?.name || 'Hotel',
            roomTypes,
            checkIn: reservation.check_in,
            checkOut: reservation.check_out,
            sessionType: session.session_type,
          }),
          session_id: session.id,
          status: EscalationStatus.OPEN,
        },
        assistantPhoneNumber,
        session.session_type,
      );

      logKpi({
        stat: KpiStat.PaymentLinkExpiryEscalationSent,
        value: 1,
        contextName: 'PaymentLinkExpiryNotificationService.sendEscalation',
        clientId: reservation.hotel_id,
      });
      return 'sent';
    } catch (err) {
      logger.error(
        `PaymentLinkExpiryNotificationService: Escalation failed for reservation ${reservation.id}: ${err}`,
      );
      logKpi({
        stat: KpiStat.PaymentLinkExpiryEscalationFailed,
        value: 1,
        contextName: 'PaymentLinkExpiryNotificationService.sendEscalation',
        clientId: reservation.hotel_id,
      });
      return 'error';
    }
  }
}
