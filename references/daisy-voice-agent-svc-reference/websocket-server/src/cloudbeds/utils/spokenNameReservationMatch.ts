import {
  findStaysBySpokenName,
  GuestOnStay,
  isLooseSpokenNameMatch,
  SpokenNameStaysOutcome,
} from '../../lockbox/matching/callerMatch';
import {
  CloudbedsGetReservationGuestEntry,
  CloudbedsGetReservationResponseData,
} from '../types';

/** Cloudbeds statuses of a stay still booked or in house; never cancelled, a no-show or checked out. */
const LOOKUP_STATUSES = new Set(['confirmed', 'not_confirmed', 'checked_in']);

export interface SpokenNameLookupCriteria {
  /** The name as the caller said it: a last name, or first and last name. */
  spokenName: string;
  /** The hotel's Cloudbeds property: a group API key can answer for its sister properties too. */
  propertyID: string;
  /** YYYY-MM-DD: only stays checking out that day. */
  checkOutDate?: string;
  /** Only stays whose Cloudbeds id or OTA confirmation number ends this way. */
  reservationIdLastFour?: string;
  /** The caller ID, to tell apart several stays that fit the name. */
  callerPhone?: string;
}

/**
 * Narrows Cloudbeds `getReservations` rows (with guest details) to the live
 * stays ({@link LOOKUP_STATUSES}) of this property with the check-out date
 * and id ending asked for, then matches the spoken name against their guests
 * with the shared, PMS-neutral {@link findStaysBySpokenName}. When no guest's
 * name fits, it looks again with the looser {@link isLooseSpokenNameMatch}.
 */
export function findReservationsBySpokenName(
  rows: CloudbedsGetReservationResponseData[],
  criteria: SpokenNameLookupCriteria,
): SpokenNameStaysOutcome<CloudbedsGetReservationResponseData> {
  const idEnding = criteria.reservationIdLastFour
    ?.replace(/[^a-z0-9]/gi, '')
    .toLowerCase();
  if (criteria.reservationIdLastFour?.trim() && !idEnding) {
    return { status: 'none' };
  }

  const seen = new Set<string>();
  const stays = rows
    .filter((reservation) => {
      const id = String(reservation.reservationID);
      if (seen.has(id)) return false;
      seen.add(id);
      return (
        (!reservation.propertyID ||
          String(reservation.propertyID) === criteria.propertyID) &&
        LOOKUP_STATUSES.has((reservation.status ?? '').toLowerCase()) &&
        (!criteria.checkOutDate ||
          !reservation.endDate ||
          reservation.endDate.slice(0, 10) === criteria.checkOutDate) &&
        (!idEnding || endsWithId(reservation, idEnding))
      );
    })
    .map((reservation) => ({
      stay: reservation,
      guests: cloudbedsGuestsOnStay(reservation),
    }));
  const close = findStaysBySpokenName(
    stays,
    criteria.spokenName,
    criteria.callerPhone,
  );
  if (close.status !== 'none') return close;
  return findStaysBySpokenName(
    stays,
    criteria.spokenName,
    criteria.callerPhone,
    isLooseSpokenNameMatch,
  );
}

/** The stay's guests; without guest details, the booking's own `guestName` ("First … Last"). */
export function cloudbedsGuestsOnStay(
  reservation: CloudbedsGetReservationResponseData,
): GuestOnStay[] {
  const guests = Object.values(reservation.guestList ?? {}).map(
    (guest: CloudbedsGetReservationGuestEntry) => ({
      firstName: guest.guestFirstName?.trim() ?? '',
      lastName: guest.guestLastName?.trim() ?? '',
      isMainGuest: guest.isMainGuest === true,
      phones: [guest.guestCellPhone, guest.guestPhone].filter(
        (phone): phone is string => !!phone,
      ),
    }),
  );
  if (guests.length > 0) return guests;
  const words = (reservation.guestName ?? '').trim().split(/\s+/);
  const lastName = words.pop() ?? '';
  return lastName
    ? [{ firstName: words.join(' '), lastName, isMainGuest: true, phones: [] }]
    : [];
}

function endsWithId(
  reservation: CloudbedsGetReservationResponseData,
  idEnding: string,
): boolean {
  return [reservation.reservationID, reservation.thirdPartyIdentifier].some(
    (id) =>
      String(id ?? '')
        .replace(/[^a-z0-9]/gi, '')
        .toLowerCase()
        .endsWith(idEnding),
  );
}
