import {
  CloudbedsGetReservationGuestEntry,
  CloudbedsGetReservationResponseData,
} from '../../cloudbeds/types';
import { findMainGuest } from '../../cloudbeds/utils/mapGetReservationToReservationDTO';
import { GuestCodeChannel } from '../../dtos/enum/GuestCodeChannel';
import { isSpokenNameMatch } from '../../lockbox/matching/callerMatch';
import { isSameGuestName } from '../../lockbox/matching/lockboxMatch';
import { guestFullName } from '../../lockbox/services/lockboxStayService';
import { Hotel } from '../../models/Hotel';
import { withTimeoutWithFallback } from '../../utils/async';
import logger from '../../utils/logger';
import { maskDigits, maskEmailAddresses } from '../../utils/maskContact';
import { isEmailAddress } from '../email/emailService';
import { textableGuestNumber } from './codeSmsService';

/** Ids, counts and reasons only, never a guest name, phone number, email address or code. */
export type LogContext = Record<string, unknown>;

/** The reservation; null when this hotel has none, 'failed' when Cloudbeds failed or timed out. */
export type ReservationRead =
  | CloudbedsGetReservationResponseData
  | null
  | 'failed';

/** The Cloudbeds reservation read must answer within this. */
const RESERVATION_LOOKUP_TIMEOUT_MS = 10 * 1000;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Whether the caller says they are this guest: the same name
 * ({@link isSameGuestName}) or one speech-to-text could have heard for it
 * ({@link isSpokenNameMatch}: a few letters off, a syllable dropped, or the
 * same sound, "Steven" for "Stephen", "Balia" for "Ambalia"). The caller
 * must give a first name that agrees with the guest's: a last name alone
 * never matches.
 */
export function isNamedGuest(
  guest: CloudbedsGetReservationGuestEntry,
  customerName: string,
): boolean {
  return (
    isSameGuestName(customerName, guestFullName(guest)) ||
    isSpokenNameMatch(
      customerName,
      guest.guestFirstName ?? '',
      guest.guestLastName ?? '',
      { requireFirstName: true },
    )
  );
}

/**
 * The guest on the reservation the caller says they are
 * ({@link isNamedGuest}). The code still only goes to a phone or email on
 * the reservation.
 */
export function guestNamed(
  reservation: CloudbedsGetReservationResponseData,
  customerName: string,
): CloudbedsGetReservationGuestEntry | undefined {
  return Object.values(reservation.guestList ?? {}).find((guest) =>
    isNamedGuest(guest, customerName),
  );
}

/**
 * The number a code goes to: that guest's cell phone or phone, else the
 * main guest's, the first one a code may be texted to
 * ({@link textableGuestNumber}). Never a number the caller gave.
 */
export function reservationMobile(
  reservation: CloudbedsGetReservationResponseData,
  guest: CloudbedsGetReservationGuestEntry | undefined,
  hotel: Hotel,
): string | null {
  const mainGuest = findMainGuest(reservation.guestList);
  for (const phone of [
    guest?.guestCellPhone,
    guest?.guestPhone,
    mainGuest?.guestCellPhone,
    mainGuest?.guestPhone,
  ]) {
    const recipient = textableGuestNumber(phone, hotel);
    if (recipient) return recipient;
  }
  return null;
}

/**
 * The address a code is emailed to: that guest's email, else the main
 * guest's, else the reservation's own (Cloudbeds keeps the main guest's
 * there too), the first one that is an email address. Never one the caller
 * gave.
 */
export function reservationEmail(
  reservation: CloudbedsGetReservationResponseData,
  guest: CloudbedsGetReservationGuestEntry | undefined,
): string | null {
  const mainGuest = findMainGuest(reservation.guestList);
  for (const email of [
    guest?.guestEmail,
    mainGuest?.guestEmail,
    reservation.guestEmail,
  ]) {
    const address = typeof email === 'string' ? email.trim() : '';
    if (isEmailAddress(address)) return address;
  }
  return null;
}

/**
 * The reservation `lookup` finds, read within
 * {@link RESERVATION_LOOKUP_TIMEOUT_MS}. A failure or timeout is logged
 * under `source` (the service's name) and answers 'failed'.
 */
export async function readReservationInTime(
  lookup: () => Promise<CloudbedsGetReservationResponseData[]>,
  source: string,
  context: LogContext,
): Promise<ReservationRead> {
  try {
    const found = await withTimeoutWithFallback<
      CloudbedsGetReservationResponseData[] | null
    >(lookup, RESERVATION_LOOKUP_TIMEOUT_MS, null);
    if (!found) {
      logger.error(`${source}: the reservation lookup timed out`, {
        ...context,
        timeoutMs: RESERVATION_LOOKUP_TIMEOUT_MS,
      });
      return 'failed';
    }
    return found[0] ?? null;
  } catch (error) {
    logger.error(`${source}: could not read the reservation from Cloudbeds`, {
      ...context,
      error: errorMessage(error),
    });
    return 'failed';
  }
}

/**
 * True once `send`, a text or email to the guest, resolved within
 * `timeoutMs`; otherwise false, with `messages.timedOut` or
 * `messages.failed` logged. Never throws.
 */
export async function sentInTime(
  channel: GuestCodeChannel,
  send: () => Promise<unknown>,
  timeoutMs: number,
  context: LogContext,
  messages: { timedOut: string; failed: string },
): Promise<boolean> {
  try {
    return await withTimeoutWithFallback(
      () => send().then(() => true),
      timeoutMs,
      false,
      () => logger.warn(messages.timedOut, context),
    );
  } catch (error) {
    // Twilio's error can quote the number texted, SES's the address.
    const message = errorMessage(error);
    logger.error(messages.failed, {
      ...context,
      error:
        channel === GuestCodeChannel.EMAIL
          ? maskEmailAddresses(message)
          : maskDigits(message),
    });
    return false;
  }
}
