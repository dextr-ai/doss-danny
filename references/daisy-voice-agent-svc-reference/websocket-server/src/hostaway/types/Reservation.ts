import { HostawayPriceComponent } from './PriceDetails';

export interface HostawayReservationRequest {
  channelId: number;
  listingMapId: string;
  guestName: string;
  guestFirstName: string;
  guestLastName: string;
  guestZipCode?: string;
  guestAddress?: string;
  guestCity?: string;
  guestCountry?: string;
  guestEmail: string;
  numberOfGuests: number;
  adults: number;
  children?: number | null;
  infants?: number | null;
  pets?: number | null;
  arrivalDate: string;
  departureDate: string;
  checkInTime?: number | null;
  checkOutTime?: number | null;
  phone: string;
  totalPrice: number;
  taxAmount?: number | null;
  isPaid: boolean | null;
  currency: string;
  financeFields?: HostawayPriceComponent[];
}

export interface HostawayReservationResult {
  id: string | number;
  listingMapId: string | number;
  listingName: string;
  channelId: string | number;
  source: string;
  channelName: string;
  reservationId: string | number;
  hostawayReservationId: string | number;
  channelReservationId: string | number;
  guestName: string;
  guestFirstName: string;
  guestLastName: string;
  guestEmail: string;
  guestAuthHash: string;
  guestPortalUrl: string;
  numberOfGuests: number;
  adults: number;
  children: number | null;
  infants: number | null;
  pets: number | null;
  arrivalDate: string;
  departureDate: string;
  checkInTime: number;
  checkOutTime: number;
  nights: number;
  phone: string;
  totalPrice: number;
  remainingBalance: number;
  taxAmount: number | null;
  isPaid: boolean | null;
  currency: string;
  [key: string]: any;
}

export interface HostawayReservationResponse {
  status: string;
  result: HostawayReservationResult;
}

export interface HostawayCancelReservationResult {
  id: string | number;
  listingMapId: string | number;
  listingName: string;
  channelId: string | number;
  source: string;
  channelName: string;
  reservationId: string | number;
  hostawayReservationId: string | number;
  channelReservationId: string | number;
  status: string;
  cancellationDate: string;
  cancelledBy: string;
}

export interface HostawayCancelReservationResponse {
  status: string;
  result: HostawayCancelReservationResult;
}

export interface HostawayModifyReservationResult {
  id: string | number;
  listingMapId: string | number;
  listingName: string;
  channelId: string | number;
  source: string;
  channelName: string;
  reservationId: string | number;
  hostawayReservationId: string | number;
  channelReservationId: string | number;
  arrivalDate: string;
  departureDate: string;
  status: string;
}

export interface HostawayModifyReservationResponse {
  status: string;
  result: HostawayModifyReservationResult;
}
