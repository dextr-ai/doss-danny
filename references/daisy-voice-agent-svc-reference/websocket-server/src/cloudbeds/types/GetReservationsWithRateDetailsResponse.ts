/**
 * Cloudbeds `GET /getReservationsWithRateDetails`: reservations with the rate
 * each room was booked on and what the booking costs, has paid and owes.
 * https://developers.cloudbeds.com/reference/get_getreservationswithratedetails-2
 */

export interface CloudbedsGetReservationsWithRateDetailsQuery {
  propertyID: string;
  /** Reservation ids, comma-separated. Ids Cloudbeds doesn't know are left out of the answer. */
  reservationID: string;
}

/** One room of a {@link CloudbedsReservationWithRateDetails}. */
export interface CloudbedsReservationRateDetailsRoom {
  roomTypeID?: string;
  roomTypeName?: string;
  subReservationID?: string;
  /** The room type's rate on the plan booked (`roomRateID` when Daisy books it). */
  rateID?: string;
  /** "<room type name> (<plan's public name>)", or the room type name alone on the base rate. */
  rateName?: string;
  /** Not in the API reference, but sent: null on the base rate. */
  ratePlanNamePublic?: string | null;
  ratePlanNamePrivate?: string | null;
  roomStatus?: string;
}

export interface CloudbedsReservationWithRateDetails {
  reservationID: string;
  propertyID?: string;
  status?: string;
  /** Total price of the booking. */
  total?: number | string;
  /** What is still owed. */
  balance?: number | string;
  balanceDetailed?: {
    subTotal?: number | string;
    additionalItems?: number | string;
    taxesFees?: number | string;
    grandTotal?: number | string;
    /** Deposit plus any other payment. */
    paid?: number | string;
  };
  propertyCurrency?: string | null;
  rooms?: CloudbedsReservationRateDetailsRoom[];
}
