import dayjs from 'dayjs';
import timezone from 'dayjs/plugin/timezone';
import utc from 'dayjs/plugin/utc';
import {
  CloudbedsDoorCodeFailureReason,
  cloudbedsReservationById,
} from '../../cloudbeds/services/doorCodeService';
import {
  CloudbedsGuestInvoiceFailureReason,
  cloudbedsGuestInvoiceService,
  CloudbedsGuestInvoiceService,
} from '../../cloudbeds/services/guestInvoiceService';
import cloudbedsReservationService, {
  CloudbedsReservationService,
} from '../../cloudbeds/services/reservationService';
import { CloudbedsGetReservationResponseData } from '../../cloudbeds/types';
import { findMainGuest } from '../../cloudbeds/utils/mapGetReservationToReservationDTO';
import { Hotel } from '../../models/Hotel';
import { HotelConfiguration } from '../../models/HotelConfiguration';
import { PmsProvider } from '../../types/enums';
import { KpiStat, KpiStatValue, logKpi } from '../../utils/kpiLogger';
import logger from '../../utils/logger';
import { maskEmail } from '../../utils/maskContact';
import { LogContext, readReservationInTime } from './guestContact';
import { GuestVerificationFailureReason } from './guestVerificationFailureReason';
import {
  guestVerificationService,
  GuestVerificationService,
  sessionRefusal,
} from './guestVerificationService';
import { invoiceRecipient, invoiceStayRefusal } from './verificationPurpose';

dayjs.extend(utc);
dayjs.extend(timezone);

const SOURCE = 'InvoiceDeliveryService';
const KPI_CONTEXT = 'InvoiceDeliveryService.sendInvoice';

/** Invoice sends per reservation, and per call, in any hour. */
export const INVOICE_SENDS_PER_HOUR = 2;

const HOUR_MS = 60 * 60 * 1000;

export enum InvoiceDeliveryFailureReason {
  /** The hotel isn't on Cloudbeds. */
  NOT_SUPPORTED = 'not_supported',
  /** Already {@link INVOICE_SENDS_PER_HOUR} sends this hour for the reservation or on this call. */
  TOO_MANY_INVOICES = 'too_many_invoices',
}

export type InvoiceDeliveryFailure =
  | InvoiceDeliveryFailureReason
  | GuestVerificationFailureReason
  | CloudbedsDoorCodeFailureReason.NOT_VERIFIED
  | CloudbedsGuestInvoiceFailureReason;

export type InvoiceDeliveryResult =
  | {
      success: true;
      /** Where it went, masked (`l•••@laura2.com`), so the agent can say so. */
      sent_to: string;
      /** `existing`: the stay's invoice was emailed. `created`: Cloudbeds made one and emails it. */
      invoice: 'existing' | 'created';
    }
  | { success: false; reason: InvoiceDeliveryFailure };

export interface InvoiceDeliveryRequest {
  sessionId: string;
  /** The session's type: calls, or text sessions the hotel lists (`checksInSession`). */
  sessionType: string;
  /** The check this call passed (`POST /daisy/guest-verification/check`). */
  verificationId: string;
  /** A request field that tried to say where the invoice goes, if any: refused. */
  requestedDestinationField?: string;
}

/**
 * Emails a checked-out stay's Cloudbeds invoice to the email address on the
 * reservation (`guestEmail`), after the caller passed the guest check on
 * this call (`POST /daisy/guest-verification/send` with `purpose: invoice`,
 * then `/check`). Never to an address the caller gives: the request can't
 * name one. The stay's existing invoice is emailed; a stay without one gets
 * a new invoice that Cloudbeds emails (`CloudbedsGuestInvoiceService`).
 *
 * The stay must be `checked_out` and have checked out within the last
 * `INVOICE_STAY_MAX_AGE_DAYS` days ({@link invoiceStayRefusal}), read again
 * here: a check passed for a door code opens no invoice for a stay that
 * hasn't checked out, and one passed for an invoice opens no door code.
 *
 * At most {@link INVOICE_SENDS_PER_HOUR} sends an hour per reservation and
 * per call, counted in this process and checked again right before a send
 * is recorded, so requests for different stays at once can't pass together;
 * a second request for a stay whose send is still running gets that send's
 * answer instead of sending again.
 * Results carry only a masked address.
 */
export class InvoiceDeliveryService {
  /** Send times (ms) per `stay:` / `call:` key, for the hourly limit. */
  private readonly recentSends = new Map<string, number[]>();
  /** The send running for each `stay:` key. */
  private readonly sending = new Map<string, Promise<InvoiceDeliveryResult>>();

  constructor(
    private readonly verifications: Pick<
      GuestVerificationService,
      'verifiedReservationId'
    > = guestVerificationService,
    private readonly cloudbeds: Pick<
      CloudbedsReservationService,
      'getReservationByIdOrThrow'
    > = cloudbedsReservationService,
    private readonly invoices: Pick<
      CloudbedsGuestInvoiceService,
      'sendInvoice'
    > = cloudbedsGuestInvoiceService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async sendInvoice(
    hotel: Hotel,
    configuration: HotelConfiguration | null,
    request: InvoiceDeliveryRequest,
  ): Promise<InvoiceDeliveryResult> {
    const context: LogContext = {
      hotelId: hotel.id,
      sessionId: request.sessionId,
      verificationId: request.verificationId,
    };
    if (hotel.pms_provider !== PmsProvider.CLOUDBEDS) {
      return this.refuse(
        hotel,
        context,
        InvoiceDeliveryFailureReason.NOT_SUPPORTED,
      );
    }
    const refusal = sessionRefusal(
      configuration,
      request.sessionType,
      SOURCE,
      context,
    );
    if (refusal) return this.refuse(hotel, context, refusal);
    if (request.requestedDestinationField) {
      logger.warn(
        `${SOURCE}: the request tried to say where the invoice goes`,
        {
          ...context,
          field: request.requestedDestinationField,
        },
      );
      return this.refuse(
        hotel,
        context,
        GuestVerificationFailureReason.DESTINATION_NOT_ALLOWED,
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
      );
    }
    const stayContext = { ...context, reservationId };
    const now = this.now();
    const stayKey = `stay:${hotel.id}:${reservationId}`;
    const limitKeys = [stayKey, `call:${hotel.id}:${request.sessionId}`];
    if (this.overLimit(limitKeys, now)) {
      return this.refuse(
        hotel,
        stayContext,
        InvoiceDeliveryFailureReason.TOO_MANY_INVOICES,
      );
    }

    // Two requests at once could otherwise both find no invoice and make two.
    const running = this.sending.get(stayKey);
    if (running) {
      logger.info(
        `${SOURCE}: an invoice send for this stay is already running; answering with its result`,
        stayContext,
      );
      return running;
    }
    const send = this.sendForStay(
      hotel,
      reservationId,
      now,
      limitKeys,
      stayContext,
    ).finally(() => this.sending.delete(stayKey));
    this.sending.set(stayKey, send);
    return send;
  }

  private async sendForStay(
    hotel: Hotel,
    reservationId: string,
    now: Date,
    limitKeys: string[],
    context: LogContext,
  ): Promise<InvoiceDeliveryResult> {
    const reservation = await readReservationInTime(
      () => cloudbedsReservationById(hotel, reservationId, this.cloudbeds),
      SOURCE,
      context,
    );
    if (reservation === 'failed') {
      return this.fail(
        hotel,
        GuestVerificationFailureReason.RESERVATION_LOOKUP_FAILED,
      );
    }
    if (!reservation) {
      return this.refuse(
        hotel,
        context,
        GuestVerificationFailureReason.RESERVATION_NOT_FOUND,
      );
    }
    const today = dayjs(now).tz(hotel.timezone).format('YYYY-MM-DD');
    const stayRefusal = invoiceStayRefusal(reservation, today);
    if (stayRefusal) return this.refuse(hotel, context, stayRefusal);
    const email = invoiceRecipient(reservation);
    if (!email) {
      return this.refuse(
        hotel,
        context,
        GuestVerificationFailureReason.NO_EMAIL_ON_RESERVATION,
      );
    }

    // Checked again with no await before the record, at the time of the send:
    // another stay's send on this call may have been recorded while this one
    // read Cloudbeds, and the hour runs from when the send happens.
    const sendingAt = this.now();
    if (this.overLimit(limitKeys, sendingAt)) {
      return this.refuse(
        hotel,
        context,
        InvoiceDeliveryFailureReason.TOO_MANY_INVOICES,
      );
    }
    // Counted before sending: a send Cloudbeds didn't confirm may still arrive.
    this.recordSend(limitKeys, sendingAt.getTime());
    const sent = await this.invoices.sendInvoice(
      hotel,
      { reservationId, mainGuestId: mainGuestId(reservation), email },
      context,
    );
    if (!sent.success) {
      return sent.reason ===
        CloudbedsGuestInvoiceFailureReason.NOTHING_TO_INVOICE
        ? this.refuse(hotel, context, sent.reason)
        : this.fail(hotel, sent.reason);
    }

    logger.info(
      `${SOURCE}: the stay's invoice was sent to the email on the reservation`,
      { ...context, invoice: sent.invoice, documentId: sent.documentId },
    );
    this.emitKpi(
      sent.invoice === 'created'
        ? KpiStat.CloudbedsGuestInvoiceCreated
        : KpiStat.CloudbedsGuestInvoiceEmailedExisting,
      hotel,
    );
    return { success: true, sent_to: maskEmail(email), invoice: sent.invoice };
  }

  /** Whether a key already has {@link INVOICE_SENDS_PER_HOUR} sends in the hour before `now`. */
  private overLimit(keys: string[], now: Date): boolean {
    const since = now.getTime() - HOUR_MS;
    return keys.some(
      (key) => this.sendsSince(key, since) >= INVOICE_SENDS_PER_HOUR,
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
    reason: InvoiceDeliveryFailure,
  ): InvoiceDeliveryResult {
    logger.info(`${SOURCE}: no invoice sent`, { ...context, reason });
    this.emitKpi(KpiStat.CloudbedsGuestInvoiceRefused, hotel);
    return { success: false, reason };
  }

  private fail(
    hotel: Hotel,
    reason: InvoiceDeliveryFailure,
  ): InvoiceDeliveryResult {
    this.emitKpi(KpiStat.CloudbedsGuestInvoiceFailed, hotel);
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

/** The main guest's Cloudbeds guest id: the recipient of an invoice that is created. */
function mainGuestId(
  reservation: CloudbedsGetReservationResponseData,
): string | undefined {
  return findMainGuest(reservation.guestList)?.guestID;
}

export const invoiceDeliveryService = new InvoiceDeliveryService();
