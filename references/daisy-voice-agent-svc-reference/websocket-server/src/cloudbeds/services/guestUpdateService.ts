import { canHaveCode } from '../../lockbox/services/lockboxStayService';
import { Hotel } from '../../models/Hotel';
import reservationRepository, {
  ReservationRepository,
} from '../../repositories/ReservationRepository';
import { textableGuestNumber } from '../../services/doorLock/codeSmsService';
import {
  guestNamed,
  isNamedGuest,
  LogContext,
  readReservationInTime,
} from '../../services/doorLock/guestContact';
import { isEmailAddress } from '../../services/email/emailService';
import { PmsProvider } from '../../types/enums';
import { withTimeoutWithFallback } from '../../utils/async';
import { clipText, passesLuhn } from '../../utils/helper';
import logger from '../../utils/logger';
import { maskDigits, maskEmailAddresses } from '../../utils/maskContact';
import { CloudbedsGetReservationResponseData } from '../types';
import { findMainGuest } from '../utils/mapGetReservationToReservationDTO';
import { cloudbedsReservationByAnyBookingId } from './doorCodeService';
import cloudbedsReservationService, {
  CloudbedsReservationService,
} from './reservationService';

const SOURCE = 'CloudbedsGuestUpdateService';

/** Signs the notes when the hotel's tool sends no `agent_name`. */
export const DEFAULT_AGENT_NAME = 'Danny';
/** The agent's note is cut to this many characters (the prefix comes on top). */
export const RESERVATION_NOTE_MAX = 500;
/** A Cloudbeds write must answer within this; the guest is on the line. */
const CLOUDBEDS_WRITE_TIMEOUT_MS = 8 * 1000;

/** A run of 13 or more digits, spaces or dashes allowed between them: longer than any phone number. */
const LONG_DIGIT_RUN = /\d(?:[ -]?\d){12,}/g;
/** The most digits a card number has. */
const CARD_NUMBER_MAX_DIGITS = 19;

/**
 * Whether a long run of digits may hold a card number: one that passes the
 * Luhn check, as Cloudbeds itself refuses (so a 13-digit Cloudbeds
 * reservation id usually stays), or one longer than a card number, which
 * can hide one (a card number with its expiry).
 */
function mayHoldCardNumber(run: string): boolean {
  const digits = run.replace(/\D/g, '');
  return digits.length > CARD_NUMBER_MAX_DIGITS || passesLuhn(digits);
}

export enum GuestUpdateFailureReason {
  /** The hotel isn't on Cloudbeds. */
  NOT_SUPPORTED = 'not_supported',
  /** Cloudbeds has no such reservation for this property. */
  RESERVATION_NOT_FOUND = 'reservation_not_found',
  /** Cloudbeds or Daisy's booking lookup failed or timed out. */
  RESERVATION_LOOKUP_FAILED = 'reservation_lookup_failed',
  /** No guest on the reservation has the name the caller gave. */
  GUEST_NOT_ON_RESERVATION = 'guest_not_on_reservation',
  /** Contact route: the caller is a guest on the reservation, but not its main guest. */
  NOT_MAIN_GUEST = 'not_main_guest',
  /** The reservation is cancelled, a no-show, not confirmed or checked out. */
  RESERVATION_NOT_ACTIVE = 'reservation_not_active',
  /** Not a full number in the hotel's country, or one of the hotel's own numbers. */
  INVALID_PHONE = 'invalid_phone',
  /** Not an email address. */
  INVALID_EMAIL = 'invalid_email',
  /** `use_caller_number`, but the session has no caller number that can be a guest's phone number. */
  CALLER_ID_UNAVAILABLE = 'caller_id_unavailable',
  /** Cloudbeds refused the note: nothing was saved. */
  NOTE_FAILED = 'note_failed',
  /**
   * Cloudbeds didn't answer the note write in time: it may or may not have
   * been saved, so the agent takes a message instead.
   */
  UPDATE_UNCERTAIN = 'update_uncertain',
}

export type GuestContactField = 'phone' | 'email';

export type ReservationNoteResult =
  | { success: true }
  | { success: false; reason: GuestUpdateFailureReason };

export type GuestContactResult =
  | {
      success: true;
      /** What the note for staff now holds. */
      saved: GuestContactField[];
    }
  | { success: false; reason: GuestUpdateFailureReason };

interface StayRequest {
  /** The call's session id, for logs. */
  sessionId: string;
  /** The Cloudbeds reservation id, an OTA confirmation number, or Daisy's `BK…` id. */
  bookingId: string;
  /** The caller's own full name. */
  customerName: string;
  /** The hotel's agent name the notes are signed with; {@link DEFAULT_AGENT_NAME} when blank. */
  agentName?: string;
}

export interface ReservationNoteRequest extends StayRequest {
  /** What staff should know, as the agent wrote it. */
  note: string;
}

export interface GuestContactRequest extends StayRequest {
  /** A phone number as the caller gave it, or the caller ID; normalised to E.164 here. */
  phone?: string;
  /** `phone` is the session's caller number ('' when it has none): an unusable one is `caller_id_unavailable`. */
  phoneIsCallerId?: boolean;
  email?: string;
}

type StayCheck =
  | {
      reservation: CloudbedsGetReservationResponseData;
      context: LogContext;
    }
  | { reason: GuestUpdateFailureReason };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** What every note starts with: "<agent name> (AI): ". */
export function reservationNotePrefix(agentName?: string): string {
  return `${agentName?.trim() || DEFAULT_AGENT_NAME} (AI): `;
}

/**
 * The note as it is saved: the agent's text on one line, any card number
 * in it removed, cut to {@link RESERVATION_NOTE_MAX} characters, after
 * {@link reservationNotePrefix}.
 */
export function reservationNoteText(note: string, agentName?: string): string {
  return `${reservationNotePrefix(agentName)}${clipText(
    note.replace(LONG_DIGIT_RUN, (run) =>
      mayHoldCardNumber(run) ? '[number removed]' : run,
    ),
    RESERVATION_NOTE_MAX,
  )}`;
}

/** The note that hands staff a contact the caller gave; the guest's profile is never changed. */
export function guestContactNoteText(
  contact: { phone?: string; email?: string },
  agentName?: string,
): string {
  const given = [
    ...(contact.phone ? [`this contact number: ${contact.phone}`] : []),
    ...(contact.email ? [`this email address: ${contact.email}`] : []),
  ];
  return `${reservationNotePrefix(agentName)}The guest gave ${given.join(' and ')} (not verified; the guest profile was not changed).`;
}

/**
 * Writes what a caller asked the agent for onto their Cloudbeds
 * reservation, always as a reservation note for staff: a note
 * ({@link addNote}), or a phone number and/or email address the main guest
 * gave ({@link addGuestContact}). Nothing else on the reservation or the
 * guest's profile is ever changed.
 *
 * Both first read the reservation behind the booking id from Cloudbeds,
 * scoped to the hotel's own property, and refuse unless the caller's name
 * is a guest's on it (the main guest's, for a contact) and the stay is
 * confirmed or checked in. The name check comes first, so a caller who
 * isn't on the reservation learns nothing about it.
 *
 * Every answer the agent can act on is a result (`success: false` with a
 * reason), never an error. Logs carry ids, field names and reasons only,
 * never a name, phone number, email address or the note.
 */
export class CloudbedsGuestUpdateService {
  constructor(
    private readonly reservations: Pick<
      ReservationRepository,
      'findReservationWithDetails'
    > = reservationRepository,
    private readonly cloudbeds: Pick<
      CloudbedsReservationService,
      'getReservationByIdOrThrow' | 'addReservationNote'
    > = cloudbedsReservationService,
    private readonly writeTimeoutMs: number = CLOUDBEDS_WRITE_TIMEOUT_MS,
  ) {}

  /**
   * Adds the agent's note ({@link reservationNoteText}) to the caller's
   * reservation, for a caller whose name is a guest's on it.
   */
  async addNote(
    hotel: Hotel,
    request: ReservationNoteRequest,
  ): Promise<ReservationNoteResult> {
    const context = this.logContext(hotel, request, 'note');
    const stay = await this.checkStay(hotel, request, context, {
      mainGuestOnly: false,
    });
    if ('reason' in stay) return this.refuse('addNote', context, stay.reason);

    const failure = await this.writeNote(
      hotel,
      stay.reservation,
      reservationNoteText(request.note, request.agentName),
      stay.context,
    );
    if (failure) return { success: false, reason: failure };
    logger.info(`${SOURCE}: note added to the reservation`, stay.context);
    return { success: true };
  }

  /**
   * Hands staff a phone number (E.164) and/or email address the main guest
   * gave, as a note on their reservation ({@link guestContactNoteText}).
   * The guest's phone and email in Cloudbeds are never written: the
   * lockbox and door-code caller-ID lookups and the text codes read them,
   * and a caller who only knows a guest's name and booking must not be able
   * to point those at their own phone. Staff decide whether to add it.
   */
  async addGuestContact(
    hotel: Hotel,
    request: GuestContactRequest,
  ): Promise<GuestContactResult> {
    const context = this.logContext(hotel, request, 'contact', [
      ...(request.phone !== undefined ? ['phone'] : []),
      ...(request.email !== undefined ? ['email'] : []),
    ]);
    if (hotel.pms_provider !== PmsProvider.CLOUDBEDS) {
      return this.refuse(
        'addGuestContact',
        context,
        GuestUpdateFailureReason.NOT_SUPPORTED,
      );
    }
    const phone =
      request.phone !== undefined
        ? textableGuestNumber(request.phone, hotel)
        : undefined;
    if (phone === null) {
      return this.refuse(
        'addGuestContact',
        context,
        request.phoneIsCallerId
          ? GuestUpdateFailureReason.CALLER_ID_UNAVAILABLE
          : GuestUpdateFailureReason.INVALID_PHONE,
      );
    }
    const email = request.email?.trim();
    if (email !== undefined && !isEmailAddress(email)) {
      return this.refuse(
        'addGuestContact',
        context,
        GuestUpdateFailureReason.INVALID_EMAIL,
      );
    }

    const stay = await this.checkStay(hotel, request, context, {
      mainGuestOnly: true,
    });
    if ('reason' in stay) {
      return this.refuse('addGuestContact', context, stay.reason);
    }
    const failure = await this.writeNote(
      hotel,
      stay.reservation,
      guestContactNoteText({ phone, email }, request.agentName),
      stay.context,
    );
    if (failure) return { success: false, reason: failure };

    const saved: GuestContactField[] = [
      ...(phone ? (['phone'] as const) : []),
      ...(email ? (['email'] as const) : []),
    ];
    logger.info(`${SOURCE}: guest contact noted on the reservation`, {
      ...stay.context,
      saved,
    });
    return { success: true, saved };
  }

  private logContext(
    hotel: Hotel,
    request: StayRequest,
    action: string,
    fields?: string[],
  ): LogContext {
    return {
      hotelId: hotel.id,
      sessionId: request.sessionId,
      bookingId: request.bookingId,
      action,
      ...(fields ? { fields } : {}),
    };
  }

  /**
   * The reservation behind the booking id, once the caller's name is a
   * guest's on it (the main guest's with `mainGuestOnly`) and it is
   * confirmed or checked in; otherwise why not.
   */
  private async checkStay(
    hotel: Hotel,
    request: StayRequest,
    context: LogContext,
    rules: { mainGuestOnly: boolean },
  ): Promise<StayCheck> {
    if (hotel.pms_provider !== PmsProvider.CLOUDBEDS) {
      return { reason: GuestUpdateFailureReason.NOT_SUPPORTED };
    }
    const reservation = await readReservationInTime(
      () =>
        cloudbedsReservationByAnyBookingId(
          hotel,
          request.bookingId,
          this.reservations,
          this.cloudbeds,
        ),
      SOURCE,
      context,
    );
    if (reservation === 'failed') {
      return { reason: GuestUpdateFailureReason.RESERVATION_LOOKUP_FAILED };
    }
    if (!reservation) {
      return { reason: GuestUpdateFailureReason.RESERVATION_NOT_FOUND };
    }
    const stayContext = {
      ...context,
      reservationId: String(reservation.reservationID),
    };

    const guest = guestNamed(reservation, request.customerName);
    if (!guest) {
      return { reason: GuestUpdateFailureReason.GUEST_NOT_ON_RESERVATION };
    }
    if (rules.mainGuestOnly) {
      const main = findMainGuest(reservation.guestList);
      if (!main || !isNamedGuest(main, request.customerName)) {
        return { reason: GuestUpdateFailureReason.NOT_MAIN_GUEST };
      }
    }
    if (!canHaveCode(reservation.status)) {
      return { reason: GuestUpdateFailureReason.RESERVATION_NOT_ACTIVE };
    }
    return { reservation, context: stayContext };
  }

  /**
   * Null once Cloudbeds saved the note within the write timeout; otherwise
   * why not: `note_failed` when Cloudbeds refused it, `update_uncertain`
   * when it didn't answer in time (it may still have been saved). Never
   * throws.
   */
  private async writeNote(
    hotel: Hotel,
    reservation: CloudbedsGetReservationResponseData,
    note: string,
    context: LogContext,
  ): Promise<GuestUpdateFailureReason | null> {
    try {
      const saved = await withTimeoutWithFallback(
        () =>
          this.cloudbeds
            .addReservationNote(hotel, String(reservation.reservationID), note)
            .then(() => true),
        this.writeTimeoutMs,
        false,
        () =>
          logger.error(
            `${SOURCE}: Cloudbeds did not answer the note write in time; it may still have been saved`,
            { ...context, timeoutMs: this.writeTimeoutMs },
          ),
      );
      return saved ? null : GuestUpdateFailureReason.UPDATE_UNCERTAIN;
    } catch (error) {
      // Cloudbeds' error can quote what was sent.
      logger.error(`${SOURCE}: Cloudbeds refused the note`, {
        ...context,
        error: maskDigits(maskEmailAddresses(errorMessage(error))),
      });
      return GuestUpdateFailureReason.NOTE_FAILED;
    }
  }

  private refuse(
    action: string,
    context: LogContext,
    reason: GuestUpdateFailureReason,
  ): { success: false; reason: GuestUpdateFailureReason } {
    logger.info(`${SOURCE}: ${action} refused`, { ...context, reason });
    return { success: false, reason };
  }
}

export const cloudbedsGuestUpdateService = new CloudbedsGuestUpdateService();
