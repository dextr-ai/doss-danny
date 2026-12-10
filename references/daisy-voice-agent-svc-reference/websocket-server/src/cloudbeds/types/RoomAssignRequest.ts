/**
 * Request / response shapes for Cloudbeds' `POST /postRoomAssign`
 * (scope write:room).
 * https://developers.cloudbeds.com/reference/post_postroomassign
 */

export interface CloudbedsPostRoomAssignRequest {
  propertyID: string;
  reservationID: string;
  subReservationID?: string;
  /** The room the reservation has now; Cloudbeds needs it to move a room. */
  oldRoomID?: string;
  newRoomID: string;
  roomTypeID: string;
}

export type CloudbedsPostRoomAssignRawResponse =
  | { success: true; message?: null }
  | { success: false; message: string };
