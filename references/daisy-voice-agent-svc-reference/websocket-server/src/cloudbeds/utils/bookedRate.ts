import { BookedRate } from '../../pms/types/IPMSReservationService';
import { roundCurrency } from '../../utils/helper';
import {
  CloudbedsReservationRateDetailsRoom,
  CloudbedsReservationWithRateDetails,
} from '../types';
import { ratePlanDisplayName } from './selectPublicRatePlan';

/**
 * The plan a room is booked on, by the name the hotel shows guests (trimmed,
 * single-spaced); null on the base rate; undefined when Cloudbeds didn't say.
 * `ratePlanNamePublic` when sent, else read from `rateName`, which Cloudbeds
 * writes as "<room type name> (<public plan name>)", or the room type name
 * alone on the base rate. A `rateName` that ends in a bracketed part the
 * room type name doesn't explain ("Deluxe Queen (Non-refundable)" with no
 * or another room type) is undefined, so the full_deposit guard refuses
 * rather than miss a non-refundable plan; any other `rateName` is taken as
 * it is.
 */
export function cloudbedsRoomRatePlan(
  room: CloudbedsReservationRateDetailsRoom,
): string | null | undefined {
  const publicName = room.ratePlanNamePublic?.trim();
  if (publicName) return ratePlanDisplayName(publicName);

  const rateName = room.rateName?.trim();
  if (!rateName) return undefined;
  const roomTypeName = room.roomTypeName?.trim();
  if (roomTypeName) {
    if (rateName === roomTypeName) return null;
    const prefix = `${roomTypeName} (`;
    if (rateName.startsWith(prefix) && rateName.endsWith(')')) {
      const planName = rateName.slice(prefix.length, -1).trim();
      if (planName) return ratePlanDisplayName(planName);
    }
  }
  if (/\(.*\)$/.test(rateName)) return undefined;
  return ratePlanDisplayName(rateName);
}

function amount(value: number | string | null | undefined): number | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string' && !value.trim()) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? roundCurrency(parsed) : undefined;
}

/**
 * A `getReservationsWithRateDetails` reservation as a {@link BookedRate}.
 * `ratePlans` is left out unless every room's plan could be read, so a
 * caller never mistakes a partly read booking for one on refundable plans.
 */
export function toBookedRate(
  reservation: CloudbedsReservationWithRateDetails,
): BookedRate {
  const plans = (reservation.rooms ?? []).map(cloudbedsRoomRatePlan);
  const ratePlans = plans.every((plan) => plan !== undefined)
    ? (plans as (string | null)[])
    : [];
  const total =
    amount(reservation.total) ??
    amount(reservation.balanceDetailed?.grandTotal);
  const paid = amount(reservation.balanceDetailed?.paid);
  const balance = amount(reservation.balance);
  return {
    ...(ratePlans.length > 0 && { ratePlans }),
    ...(total !== undefined && { total }),
    ...(paid !== undefined && { paid }),
    ...(balance !== undefined && { balance }),
  };
}
