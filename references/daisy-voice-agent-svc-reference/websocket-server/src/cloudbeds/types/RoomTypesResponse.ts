/** Catalog-only query — returns all room type definitions without date/availability filtering. */
export interface CloudbedsGetRoomTypesCatalogQuery {
  propertyIDs: string;
}

/**
 * `GET /getRoomTypes` response shapes.
 *
 * `roomsAvailable` reports the per-property inventory for the requested
 * window. `roomRate` is the headline nightly rate (pre-tax, per Cloudbeds
 * docs) and is useful only as a quick availability signal — detailed
 * pricing lives in the `getRate` response.
 */

export interface CloudbedsRoomType {
  propertyID: string;
  roomTypeID: string;
  roomTypeName: string;
  roomTypeNameShort?: string;
  roomTypeDescription?: string;
  isPrivate?: boolean;
  maxGuests?: number;
  adultsIncluded?: number;
  childrenIncluded?: number;
  infantsIncluded?: number;
  roomsAvailable: number;
  roomTypeUnits?: number;
  roomRate?: number;
  roomTypePhotos?: string[];
  roomTypeFeatures?: string[];
}

export interface CloudbedsPropertyRoomTypes {
  propertyID: string;
  propertyName?: string;
  roomTypes: CloudbedsRoomType[];
}

export type CloudbedsRoomTypesResponseData = CloudbedsPropertyRoomTypes[];

/** Catalog response — flat array of room types, no date/availability params needed. */
export type CloudbedsRoomTypesCatalogResponseData = CloudbedsRoomType[];

/**
 * `GET /getAvailableRoomTypes` response — flattened, per-room-type array
 * (same shape as the catalog response) that `CloudbedsClient.getAvailableRoomTypes`
 * produces after normalizing the raw nested payload below. Cloudbeds support
 * recommends this endpoint over `getRoomTypes` as a workaround for a bug
 * where `getRoomTypes` intermittently errors for same-day check-ins.
 */
export type CloudbedsAvailableRoomTypesResponseData = CloudbedsRoomType[];

/**
 * Raw `GET /getAvailableRoomTypes` wire payload — nested per property,
 * unlike `getRoomTypes`/the catalog endpoint. Room entries omit `propertyID`
 * (only present on the parent) and Cloudbeds sends the numeric fields
 * (`roomsAvailable`, `maxGuests`, `adultsIncluded`, `childrenIncluded`,
 * `infantsIncluded`) as strings here. A room type is listed once per rate
 * plan (`ratePlanNamePublic`/`roomRateID`); `getRate` takes no rate plan
 * selector and always resolves to the plan named `"default"`, so
 * `CloudbedsClient.getAvailableRoomTypes` keeps only that entry per room
 * type and coerces the numeric fields when flattening into
 * `CloudbedsAvailableRoomTypesResponseData`.
 */
export interface CloudbedsAvailableRoomTypesRawEntry {
  propertyID: string;
  propertyCurrency?: {
    currencyCode: string;
    currencySymbol: string;
    currencyPosition: string;
  };
  propertyRooms: Array<
    Omit<
      CloudbedsRoomType,
      | 'propertyID'
      | 'roomsAvailable'
      | 'maxGuests'
      | 'adultsIncluded'
      | 'childrenIncluded'
      | 'infantsIncluded'
    > & {
      roomsAvailable: number | string;
      maxGuests?: number | string;
      adultsIncluded?: number | string;
      childrenIncluded?: number | string;
      infantsIncluded?: number | string;
      roomRateID?: string;
      ratePlanNamePublic?: string;
      ratePlanNamePrivate?: string;
      /** Set when the plan is derived from another one (e.g. a % off the base plan). */
      derivedType?: 'fixed' | 'percentage' | null;
      /** Only with `detailedRates=true`: one entry per night of the stay. */
      roomRateDetailed?: Array<{
        date: string;
        rate: number | string | null;
      }> | null;
    }
  >;
}

export type CloudbedsAvailableRoomTypesRawResponseData =
  CloudbedsAvailableRoomTypesRawEntry[];

/** One night of a rate plan row: the room rate Cloudbeds charges for that date. */
export interface CloudbedsRatePlanNight {
  date: string; // YYYY-MM-DD
  rate: number;
}

/**
 * One row of `GET /getAvailableRoomTypes?detailedRates=true`, as
 * `CloudbedsClient.getAvailableRoomTypesWithRatePlans` returns it: a room type
 * on one of the rate plans the hotel sells publicly (a plan behind a promo
 * code only appears when that `promoCode` is sent).
 * Cloudbeds lists a plan only when it covers every night of the stay.
 * `roomRateID` is what `postReservation` takes as `rooms[i][roomRateID]`.
 */
export interface CloudbedsRoomTypeRatePlan extends CloudbedsRoomType {
  roomRateID: string;
  /** `"default"` for the property's base plan. */
  ratePlanNamePublic: string;
  derivedType?: 'fixed' | 'percentage' | null;
  roomRateDetailed: CloudbedsRatePlanNight[];
  /** Set on rows Cloudbeds returned for this promo code (sent as `promoCode`); such a plan is never listed without it. */
  promoCode?: string;
}

/** The public rate plan a Cloudbeds price is on (`rate_code_config.public_rate_plans`). */
export interface CloudbedsQuotedRatePlan {
  /** Cloudbeds `roomRateID`, booked as `rooms[i][roomRateID]`. */
  rate_id: string;
  /** The plan's public name; null for the default plan. */
  rate_code: string | null;
  /** The default plan's room total for the stay, before taxes and fees (comparable with `base_rate`), when Cloudbeds offers it. */
  standard_total: number | null;
  /** The promo code this plan needs, when the guest's code gave the lowest price. */
  promo_code?: string;
  /** The guest's code when it didn't give the lowest price: `rate_code` is its plan, or null when the code has no plan for this room and stay. */
  promo_code_not_applied?: { promo_code: string; rate_code: string | null };
}
