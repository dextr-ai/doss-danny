/**
 * Cloudbeds webhook payload types.
 *
 * Cloudbeds webhooks POST minimal JSON payloads to our endpoint.
 * Full reservation details must be fetched via getReservation.
 *
 * `propertyID`/`propertyId` arrive on the wire as a JSON number (hence the
 * `number` half of the union below), which risks precision loss for property
 * IDs on newer Cloudbeds "islands" whose IDs exceed Number.MAX_SAFE_INTEGER.
 * `propertyID_str`/`propertyId_str` carry the same value as a string and
 * should be preferred wherever present.
 */

export interface CloudbedsWebhookBasePayload {
  version: string;
  timestamp: number;
  event: string;
}

export interface CloudbedsReservationCreatedPayload extends CloudbedsWebhookBasePayload {
  propertyID: string | number;
  propertyID_str?: string;
  reservationID: string;
  startDate: string;
  endDate: string;
}

export interface CloudbedsReservationStatusChangedPayload extends CloudbedsWebhookBasePayload {
  propertyID: string | number;
  propertyID_str?: string;
  reservationID: string;
  status: string;
  /** One entry per room; a multi-room reservation lists every room here. */
  subReservations?: CloudbedsDatesChangedSubReservation[];
}

export interface CloudbedsReservationModifiedPayload extends CloudbedsWebhookBasePayload {
  propertyId: string | number;
  propertyId_str?: string;
  reservationId: string;
}

/** One room's new stay in a reservation/dates_changed payload. */
export interface CloudbedsDatesChangedSubReservation {
  id: string;
  subReservationId?: string;
  roomId?: string | null;
  bookingRoomId?: string;
  startDate: string;
  endDate: string;
}

/** Stay dates changed; subReservations has each room's own dates. */
export interface CloudbedsDatesChangedPayload extends CloudbedsWebhookBasePayload {
  propertyId: string | number;
  propertyId_str?: string;
  reservationId: string;
  startDate?: string;
  endDate?: string;
  subReservations?: CloudbedsDatesChangedSubReservation[];
}

/**
 * A room's type changed. If several types changed at once, roomTypeId names
 * only one of them, so the full reservation must be read.
 */
export interface CloudbedsAccommodationTypeChangedPayload extends CloudbedsWebhookBasePayload {
  propertyId: string | number;
  propertyId_str?: string;
  reservationId: string;
  subReservationId?: string;
  roomTypeId?: string | number;
}

/**
 * One room (sub-reservation) was removed from a reservation. subReservationId
 * is the id Dextr stores as that room's external_id.
 */
export interface CloudbedsAccommodationRemovedPayload extends CloudbedsWebhookBasePayload {
  propertyId: string | number;
  propertyId_str?: string;
  reservationId: string;
  subReservationId: string;
  roomTypeId?: number;
  roomId?: string | number | null;
  bookingRoomId?: string;
}

export interface CloudbedsAppStateChangedPayload extends CloudbedsWebhookBasePayload {
  propertyID: string | number;
  propertyID_str?: string;
  clientID: string;
  oldState: string;
  newState: string;
}

export interface CloudbedsWebhookResponse {
  success: boolean;
  message: string;
  reservation_id?: string;
}
