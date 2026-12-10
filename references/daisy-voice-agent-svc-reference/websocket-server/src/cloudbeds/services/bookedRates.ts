import { Hotel as HotelModel } from '../../models/Hotel';
import { BookedRate } from '../../pms/types/IPMSReservationService';
import { withTimeoutWithFallback } from '../../utils/async';
import { CloudbedsAPIError } from '../errors';
import {
  CloudbedsGetReservationsWithRateDetailsQuery,
  CloudbedsReservationWithRateDetails,
} from '../types';
import { toBookedRate } from '../utils/bookedRate';
import type { CloudbedsCredentials } from './cloudbedsCredentials';

/** Default budget for {@link readCloudbedsBookedRates} (the cancel guard); the reservation lookup passes a shorter one. */
export const BOOKED_RATES_TIMEOUT_MS = 4_000;

/** What {@link readCloudbedsBookedRates} needs: the hotel's credentials and the Cloudbeds call. */
export interface CloudbedsBookedRatesDeps {
  resolveCredentials(hotel: HotelModel): Promise<CloudbedsCredentials>;
  getReservationsWithRateDetails(
    query: CloudbedsGetReservationsWithRateDetailsQuery,
    ctx: { apiToken: string; hotelId?: string },
  ): Promise<CloudbedsReservationWithRateDetails[]>;
}

/**
 * `IPMSReservationService.getBookedRates` for Cloudbeds: the hotel's
 * credentials, then one `getReservationsWithRateDetails` call for every id,
 * both within `timeoutMs`. The plan names come from each room's
 * `ratePlanNamePublic`, else its `rateName` ({@link toBookedRate}). Throws on
 * a Cloudbeds or credentials error, and when the budget runs out.
 */
export async function readCloudbedsBookedRates(
  deps: CloudbedsBookedRatesDeps,
  hotel: HotelModel,
  reservationIds: string[],
  timeoutMs: number = BOOKED_RATES_TIMEOUT_MS,
): Promise<Map<string, BookedRate>> {
  const ids = [
    ...new Set(reservationIds.map((id) => id.trim()).filter(Boolean)),
  ];
  if (ids.length === 0) return new Map();

  const reservations = await withTimeoutWithFallback(
    async () => {
      const { propertyID, apiToken, hotelId } =
        await deps.resolveCredentials(hotel);
      return deps.getReservationsWithRateDetails(
        { propertyID, reservationID: ids.join(',') },
        { apiToken, hotelId },
      );
    },
    timeoutMs,
    null,
  );
  if (!reservations) {
    throw new CloudbedsAPIError(
      `readCloudbedsBookedRates: no answer within ${timeoutMs}ms`,
      504,
    );
  }
  return new Map(
    reservations
      .filter((reservation) => ids.includes(String(reservation.reservationID)))
      .map((reservation) => [
        String(reservation.reservationID),
        toBookedRate(reservation),
      ]),
  );
}
