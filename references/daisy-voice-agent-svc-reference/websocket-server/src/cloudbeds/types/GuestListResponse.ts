/**
 * Cloudbeds `GET /getGuestList`: one row per reservation of each guest that
 * matches the filters. The phone filters match the stored text exactly.
 * https://developers.cloudbeds.com/reference/get_getguestlist-2
 */
export interface CloudbedsGetGuestListQuery {
  /** Comma-separated property ids; Daisy sends the hotel's own one. */
  propertyIDs: string;
  guestPhone?: string;
  guestCellPhone?: string;
  /** Comma-separated reservation statuses, e.g. `checked_out,checked_in`. */
  status?: string;
  excludeSecondaryGuests?: boolean;
  /** At most 100. */
  pageSize?: number;
}

/**
 * One row of a guest list. Only the fields Daisy reads are typed: Cloudbeds
 * also sends the guest's last name, email, address and documents, which
 * Daisy never uses or logs.
 */
export interface CloudbedsGuestListEntry {
  reservationID?: string | number | null;
  /** The guest profile; one profile can hold several reservations, but the list gives one row per profile. */
  guestID?: string | number | null;
  guestFirstName?: string | null;
  /** Left out unless Cloudbeds is asked for more of the guest's information. */
  status?: string | null;
  isMainGuest?: boolean | null;
  isAnonymized?: boolean | null;
  /** When the reservation was last changed, e.g. `2026-08-16 11:02:13`. */
  dateModified?: string | null;
}

/**
 * Cloudbeds documents `data` as an object keyed by guest id (whose values can
 * be lists); it also answers with a plain list.
 */
export type CloudbedsGuestListRawData =
  | CloudbedsGuestListEntry[]
  | Record<string, CloudbedsGuestListEntry | CloudbedsGuestListEntry[]>;
