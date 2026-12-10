import { roundCurrency } from '../../utils/helper';
import {
  GetReservationResponse,
  GetReservationStayDateResponse,
} from '../types/GetReservationResponse';

/**
 * Stayntouch's getReservation API may include departure_date as an extra entry
 * in stay_dates (often last, but ordering is not guaranteed). Remove any
 * matching entry so stay_dates represent occupied nights only.
 */
export function stripCheckoutDateFromStayDates<T extends { date: string }>(
  stayDates: T[] | undefined,
  departureDate: string | undefined,
): T[] | undefined {
  if (!stayDates?.length || !departureDate) {
    return stayDates;
  }

  const withoutCheckout = stayDates.filter(
    (stayDate) => stayDate.date !== departureDate,
  );
  if (withoutCheckout.length === stayDates.length) {
    return stayDates;
  }

  return withoutCheckout;
}

/** Normalizes stay_dates on a getReservation response before use downstream. */
export function normalizeGetReservationStayDates(
  reservation: GetReservationResponse,
): GetReservationResponse {
  const normalizedStayDates = stripCheckoutDateFromStayDates(
    reservation.stay_dates,
    reservation.departure_date,
  );

  if (normalizedStayDates === reservation.stay_dates) {
    return reservation;
  }

  return {
    ...reservation,
    stay_dates: normalizedStayDates,
  };
}

/**
 * Totals the occupied nights of a getReservation response. `amount` already
 * includes inclusive tax, so only exclusive tax is added on top. Mirrors how
 * quotes are stored: `taxes` carries exclusive tax only.
 */
export function computeStayDatesTotals(
  stayDates: GetReservationStayDateResponse[],
): { totalAmount: number; exclusiveTax: number } {
  const toNumber = (value: string | number | undefined): number => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  };

  let totalAmount = 0;
  let exclusiveTax = 0;
  for (const stayDate of stayDates) {
    const nightExclusiveTax = toNumber(stayDate.exclusive_tax_amount);
    totalAmount += toNumber(stayDate.amount) + nightExclusiveTax;
    exclusiveTax += nightExclusiveTax;
  }

  return {
    totalAmount: roundCurrency(totalAmount),
    exclusiveTax: roundCurrency(exclusiveTax),
  };
}
