/* global URL */
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import {
  CloudbedsDoorCodeFailureReason,
  stayDateRefusal,
} from '../../cloudbeds/services/doorCodeService';
import { CloudbedsGetReservationResponseData } from '../../cloudbeds/types';
import { GuestVerificationPurpose } from '../../dtos/enum/GuestVerificationPurpose';
import {
  calendarDate,
  canHaveCode,
} from '../../lockbox/services/lockboxStayService';
import { HotelConfiguration } from '../../models/HotelConfiguration';
import { PARKING_REGISTRATION_URL_MAX } from '../../types/hotelConfiguration';
import { isEmailAddress } from '../email/emailService';
import { GuestVerificationFailureReason } from './guestVerificationFailureReason';

dayjs.extend(utc);

/** A stay's invoice is sent when it checked out at most this many days ago. */
export const INVOICE_STAY_MAX_AGE_DAYS = 365;

const DATE_REFUSALS: Partial<
  Record<CloudbedsDoorCodeFailureReason, GuestVerificationFailureReason>
> = {
  [CloudbedsDoorCodeFailureReason.RESERVATION_NOT_ACTIVE]:
    GuestVerificationFailureReason.RESERVATION_NOT_ACTIVE,
  [CloudbedsDoorCodeFailureReason.NOT_IN_STAY_WINDOW]:
    GuestVerificationFailureReason.NOT_IN_STAY_WINDOW,
};

/**
 * The address a stay's invoice goes to: the reservation's own guest email
 * (Cloudbeds' `guestEmail`, the main guest's), when it is an email address.
 * Never another guest's on the reservation, and never one the caller gives.
 */
export function invoiceRecipient(
  reservation: CloudbedsGetReservationResponseData,
): string | null {
  const address =
    typeof reservation.guestEmail === 'string'
      ? reservation.guestEmail.trim()
      : '';
  return isEmailAddress(address) ? address : null;
}

/**
 * Why the stay can't have its invoice, whoever is asking, or null: the
 * reservation isn't `checked_out`, or it has no check-out date or checked
 * out more than {@link INVOICE_STAY_MAX_AGE_DAYS} days before `today`
 * (`YYYY-MM-DD`, the hotel's timezone). A check-out date after today
 * passes: a guest who left early.
 */
export function invoiceStayRefusal(
  reservation: CloudbedsGetReservationResponseData,
  today: string,
): GuestVerificationFailureReason | null {
  if (reservation.status?.trim().toLowerCase() !== 'checked_out') {
    return GuestVerificationFailureReason.NOT_CHECKED_OUT;
  }
  const checkOut = calendarDate(reservation.endDate);
  const oldest = dayjs
    .utc(today)
    .subtract(INVOICE_STAY_MAX_AGE_DAYS, 'day')
    .format('YYYY-MM-DD');
  if (!checkOut || checkOut < oldest) {
    return GuestVerificationFailureReason.INVOICE_STAY_TOO_OLD;
  }
  return null;
}

/**
 * Why a caller can't be verified for the stay, whoever is asking, or null:
 * it isn't confirmed or checked in, or it has no check-out date or checked
 * out before `today` (`YYYY-MM-DD`, the hotel's timezone). Unlike a door
 * code, a stay that starts later passes.
 */
export function verifyStayRefusal(
  reservation: CloudbedsGetReservationResponseData,
  today: string,
): GuestVerificationFailureReason | null {
  if (!canHaveCode(reservation.status)) {
    return GuestVerificationFailureReason.RESERVATION_NOT_ACTIVE;
  }
  const checkOut = calendarDate(reservation.endDate);
  if (!checkOut || checkOut < today) {
    return GuestVerificationFailureReason.NOT_IN_STAY_WINDOW;
  }
  return null;
}

/**
 * Why the stay can't have a guest check for `purpose` on `today`
 * (`YYYY-MM-DD`, the hotel's timezone), or null. A door code needs a live
 * stay covering today ({@link stayDateRefusal}); an invoice a stay that
 * checked out ({@link invoiceStayRefusal}) with an email address to send it
 * to ({@link invoiceRecipient}), so no code is sent for an invoice that
 * can't go anywhere; verifying a caller a stay that hasn't checked out
 * ({@link verifyStayRefusal}). The route each check opens applies its own
 * rule again, and a `verify` check is never read as a door code or invoice
 * check, so it opens neither.
 */
export function stayRefusalFor(
  purpose: GuestVerificationPurpose,
  reservation: CloudbedsGetReservationResponseData,
  today: string,
): GuestVerificationFailureReason | null {
  if (purpose === GuestVerificationPurpose.INVOICE) {
    return (
      invoiceStayRefusal(reservation, today) ??
      (invoiceRecipient(reservation)
        ? null
        : GuestVerificationFailureReason.NO_EMAIL_ON_RESERVATION)
    );
  }
  if (purpose === GuestVerificationPurpose.VERIFY) {
    return verifyStayRefusal(reservation, today);
  }
  const refusal = stayDateRefusal(reservation, today);
  return refusal
    ? (DATE_REFUSALS[refusal] ??
        GuestVerificationFailureReason.RESERVATION_NOT_ACTIVE)
    : null;
}

/**
 * The hotel's vehicle registration page
 * (`door_lock_config.parking_registration_url`), or null when it has none.
 * Read defensively, as the stored config can be written without the API's
 * validator: only an https link within the validator's length limit counts.
 */
export function parkingRegistrationUrl(
  configuration: HotelConfiguration | null | undefined,
): string | null {
  const url = configuration?.door_lock_config?.parking_registration_url;
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (trimmed.length > PARKING_REGISTRATION_URL_MAX) return null;
  try {
    return new URL(trimmed).protocol === 'https:' ? trimmed : null;
  } catch {
    return null;
  }
}
