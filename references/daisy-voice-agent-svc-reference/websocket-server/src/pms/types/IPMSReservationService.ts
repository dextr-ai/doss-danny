// Base interface that all PMS reservation services must implement

import { Customer } from '../../dtos/Customer';
import { Quote } from '../../dtos/Quote';
import { Reservation } from '../../dtos/Reservation';
import { Discount } from '../../models/Discount';
import { Hotel } from '../../models/Hotel';
import { PeoplePerRoom } from '../../models/request/roomReservation';
import { RateCalendar } from '../../models/response/rateCalendar';
import { AddReservationNotesRequest } from '../../stayntouch/types/ReservationNoteRequest';
import { PMSQuote } from './Quote';
import { PMSQuoteRequest } from './QuoteRequest';

/**
 * Context passed to buildPartnerNotes so each PMS service can format
 * notes according to its own conventions.
 */
export interface ReservationNotesContext {
  numPets?: number;
  discountNote?: string | null;
}

/** What a caller gave to find their stay by name: the name as heard, plus one more detail. */
export interface SpokenNameLookupRequest {
  guestName: string;
  /** YYYY-MM-DD. */
  checkOutDate?: string;
  reservationIdLastFour?: string;
  /** The caller ID, to tell apart several guests that fit the name. */
  callerPhone?: string;
}

/**
 * A PMS's answer to {@link IPMSReservationService.findReservationsBySpokenName}.
 * `candidates` is how many stays the PMS listed for the detail given.
 */
export type SpokenNameLookup =
  /** One guest's stays (usually one). */
  | {
      status: 'found';
      reservations: Reservation[];
      exactName: boolean;
      byCallerId: boolean;
      candidates: number;
    }
  /** Different guests' stays fit the name: only their first names, to ask the caller which. */
  | { status: 'several'; firstNames: string[]; candidates: number }
  /** The PMS answered, and no live stay with that detail has a guest with that name. */
  | { status: 'none'; candidates: number }
  /** The PMS couldn't be asked, or didn't answer in time. */
  | { status: 'failed' };

/** Whose stays to list: the caller's own number, at one hotel. */
export interface StayHistoryRequest {
  /** The caller's number as Daisy holds it. */
  phone: string;
  /** Also list a stay the guest is checked in on now, besides those they checked out of. */
  includeCurrentStay: boolean;
  /** How long each PMS request may take. */
  timeoutMs: number;
}

/** A reservation under the number that counts as a stay. */
export interface PhoneStay {
  /** The PMS reservation id, as {@link IPMSReservationService.lookupReservationsById} takes it. */
  reservationId: string;
  /** As the PMS holds it, unchecked. */
  firstName: string | null;
  isMainGuest: boolean;
  /** When the PMS last changed the reservation; compared as text. */
  modifiedAt: string;
  /** YYYY-MM-DD, when the PMS listed it with the stay; else read with `lookupReservationsById`. */
  checkIn?: string | null;
  /** YYYY-MM-DD, when the PMS listed it with the stay. */
  checkOut?: string | null;
  /** The (first) room's type name, when the PMS listed it with the stay. */
  roomTypeName?: string | null;
}

/** A PMS's answer to {@link IPMSReservationService.getStayHistoryByPhone}. */
export interface StayHistoryByPhone {
  /** A reservation found by several searches can be listed more than once. */
  stays: PhoneStay[];
  /** False when some of the PMS searches failed, so stays may be missing. */
  complete: boolean;
}

/**
 * The rate a PMS booking is on and its money, as the PMS reports it
 * ({@link IPMSReservationService.getBookedRates}). Amounts are in the
 * hotel's currency, rounded to cents; each is left out when the PMS didn't
 * send it.
 */
export interface BookedRate {
  /**
   * The rate plan of each room, by the name the hotel shows guests; null on
   * the property's base (standard) rate. Left out when a room's plan couldn't
   * be read.
   */
  ratePlans?: (string | null)[];
  /**
   * Each room's rate code (Mews short code), alongside `ratePlans`, for PMSs
   * whose rates have one; `full_deposit` matches either.
   */
  rateCodes?: (string | null)[];
  /** The booking's total: rooms, items, taxes and fees. */
  total?: number;
  paid?: number;
  /** What is still owed. */
  balance?: number;
}

/**
 * A raw card for a PMS that takes payment in its create call. It is held in
 * memory for one request and never persisted, logged or returned.
 */
export interface PmsCardDetails {
  pan: string;
  cvv: string;
  expiryMonth: number;
  expiryYear: number;
  cardHolderName?: string;
}

/**
 * Parameters for creating a reservation in the PMS
 */
export interface CreateReservationParams {
  reservation: Reservation;
  customer: Customer;
  quote: Quote;
  discount?: Discount | null;
  notes_from_partner?: string;
  card?: PmsCardDetails;
}

/**
 * Response from creating a reservation in the PMS
 */
export interface CreateReservationResponse {
  reservation_id: string;
  notes_from_partner?: string;
  external_public_id?: string;
  [key: string]: any; // Allow PMS-specific fields
}

export interface IPMSReservationService {
  // ========== AVAILABILITY METHODS ==========

  /**
   * Validate room availability
   */
  validateRoomAvailability(...args: any[]): Promise<void>;

  /**
   * Get single room availability with full quote details
   */
  getRoomAvailabilityWithQuote(...args: any[]): Promise<any>;

  /**
   * Get single room availability with lite quote details (faster)
   */
  getRoomAvailabilityWithQuoteLite(...args: any[]): Promise<any>;

  /**
   * Get single room availability with lite quote details, sourced from an
   * alternate PMS availability endpoint. Currently Cloudbeds-only — a
   * workaround for a Cloudbeds bug where `getRoomTypes` intermittently
   * errors for same-day check-ins. Other PMS services throw "not supported".
   */
  getRoomAvailabilityWithQuoteLiteV2(...args: any[]): Promise<any>;

  /**
   * Get multi-room availability with full quote details
   */
  getMultiRoomAvailabilityWithQuote(...args: any[]): Promise<any>;

  /**
   * Get multi-room availability with lite quote details (faster)
   */
  getMultiRoomAvailabilityWithQuoteLite(...args: any[]): Promise<any>;

  /**
   * Get multi-room availability with lite quote details, sourced from an
   * alternate PMS availability endpoint. Currently Cloudbeds-only — a
   * workaround for a Cloudbeds bug where `getRoomTypes` intermittently
   * errors for same-day check-ins. Other PMS services throw "not supported".
   */
  getMultiRoomAvailabilityWithQuoteLiteV2(...args: any[]): Promise<any>;

  /**
   * Get all available rates for a specific room type, ignoring allowed-rate-code restrictions.
   */
  getAllRatesForRoomType(...args: any[]): Promise<any>;

  /**
   * Get web room availability with full quote details
   */
  getWebRoomAvailabilityV2(...args: any[]): Promise<any>;

  /**
   * Nightly rate and availability per room type for each night from startDate to
   * endDate (both inclusive), for the public rate calendar widget.
   *
   * Optional — only PMS services with a calendar or rate-grid API implement this.
   */
  getRateCalendar?(
    businessId: string,
    startDate: string,
    endDate: string,
  ): Promise<RateCalendar>;

  /**
   * Finds a caller's stays by the name they said and a check-out date or
   * reservation id ending, allowing for misheard names (the shared matcher in
   * `lockbox/matching/callerMatch.ts`). Never throws: `failed` lets the caller
   * fall back to the exact name search.
   *
   * Optional — only PMS services that can list stays by check-out date implement this.
   */
  findReservationsBySpokenName?(
    hotel: Hotel,
    request: SpokenNameLookupRequest,
  ): Promise<SpokenNameLookup>;

  /**
   * The rate and money of each listed reservation (PMS ids), by id, read in
   * one PMS call. A reservation the PMS doesn't return is left out. Throws
   * when the PMS can't be asked or doesn't answer within `timeoutMs` (the
   * service's own default when not given).
   *
   * Optional — only PMS services that report a booking's rate plan implement this.
   */
  getBookedRates?(
    hotel: Hotel,
    reservationIds: string[],
    timeoutMs?: number,
  ): Promise<Map<string, BookedRate>>;

  /**
   * The reservations booked under a phone number at the hotel that the guest
   * checked out of (and, with `includeCurrentStay`, is checked in on now),
   * for the loyal-guest stay count. Throws when the PMS couldn't be searched
   * at all.
   *
   * Optional — only PMS services that can search guests by phone implement this.
   */
  getStayHistoryByPhone?(
    hotel: Hotel,
    request: StayHistoryRequest,
  ): Promise<StayHistoryByPhone>;

  // ========== RESERVATION CRUD METHODS ==========

  /**
   * Create a reservation in the PMS
   * @param params - Object containing reservation, customer, quote, discount, and notes data
   * @returns PMS-specific response with reservation_id and optional notes
   */
  createReservation(
    params: CreateReservationParams,
  ): Promise<CreateReservationResponse>;

  /**
   * Cancel a reservation
   */
  cancelReservation(...args: any[]): Promise<any>;

  /**
   * Modify an existing reservation
   */
  modifyReservation(...args: any[]): Promise<any>;

  /**
   * Check availability and compute pricing delta for an external direct reservation modification.
   * Does not require a stored quote in the database.
   */
  getExternalModificationInfo(...args: any[]): Promise<any>;

  /**
   * Modify an external direct reservation (Hotel Website / Property source) in the PMS.
   * Does not persist the modification to the local database.
   */
  modifyExternalDirectReservation(...args: any[]): Promise<any>;

  /**
   * Cancel an external direct reservation (Hotel Website / Property source) in the PMS.
   */
  cancelExternalDirectReservation(...args: any[]): Promise<any>;

  /**
   * Given a rate code string (e.g. "BAR"), return the corresponding PMS rate ID
   * (numeric for most providers, UUID string for Mews), or undefined if no match is found.
   * Used to resolve rate IDs when only the code is known.
   * hotelId is the PMS-facing id: numeric business_id for most providers, hotel.id UUID for Mews.
   */
  getRateIdByCode(
    hotelId: number | string,
    rateCode: string,
  ): Promise<number | string | undefined>;

  /**
   * Look up reservations in the PMS by external / confirmation id when no local row exists.
   */
  lookupReservationsById(
    hotel: Hotel,
    bookingId: string,
  ): Promise<Reservation[]>;

  /**
   * Look up reservations in the PMS by guest phone when no local row exists.
   */
  lookupReservationsByPhone(
    hotel: Hotel,
    phoneNumber: string,
    maxResults?: number,
  ): Promise<Reservation[]>;

  // ========== ROOM INFO METHODS ==========

  /**
   * Get rooms information (unit groups, room types, etc.)
   * Renamed from getUnitGroups to be PMS-agnostic
   */
  getRoomsInfo(businessId: string): Promise<any>;

  /**
   * Get a map of room IDs to room type names
   * @param businessId - Business/property ID
   * @param roomIds - Array of room IDs to get names for
   * @param roomsInfo - Optional cached rooms info to avoid extra API call
   * @returns Map of room ID to room type name
   */
  getRoomTypeMap(...args: any[]): Promise<Map<string, string>>;

  /**
   * Validate that the requested occupancy per room doesn't exceed
   * PMS-specific capacity limits.  Each PMS has its own room-info shape
   * and capacity rules so the validation lives here, not in the orchestrator.
   *
   * @param peoplePerRoom - requested occupancy keyed by room ID
   * @param roomsInfo     - the result of getRoomsInfo() for the same hotel
   * @param hotelId       - hotel UUID (for hotel-specific overrides)
   */
  validateMultiRoomOccupancy(
    peoplePerRoom: PeoplePerRoom,
    roomsInfo: any,
    hotelId: string,
  ): Promise<void>;

  // ========== QUOTE METHODS ==========

  /**
   * Get quote for a reservation with pet fees and discounts applied
   * Uses PMS-agnostic parameters (room_id instead of unit_group_id/room_type_id)
   * Each PMS service should:
   * - Map room_id to their PMS-specific field (unit_group_id for ResNexus, room_type_id for Cloudbeds, etc.)
   * - Fetch the base quote from their PMS API
   * - Apply hotel-specific pet fees (if applicable)
   * - Apply customer discounts (if applicable)
   * - Apply payment configuration (force full payment if configured)
   * - Calculate final total amount
   */
  getQuote(params: PMSQuoteRequest): Promise<PMSQuote>;

  /**
   * Get quote for a reservation modification with pet fees, discounts, and payment config applied
   * Handles date extensions, shortenings, and complete date changes
   * Uses PMS-agnostic parameters (room_id instead of unit_group_id/room_type_id)
   * Each PMS service should:
   * - Map room_id to their PMS-specific field (unit_group_id for ResNexus, room_type_id for Cloudbeds, etc.)
   * - Calculate quote changes based on date modifications
   * - Apply hotel-specific pet fees (if applicable)
   * - Apply customer discounts (if applicable)
   * - Apply payment configuration (force full payment if configured)
   * - Calculate final total amount
   */
  getQuoteForModification(...args: any[]): Promise<PMSQuote>;

  // ========== PMS-SPECIFIC RESERVATION ENRICHMENT ==========

  /**
   * Whether this PMS supports fetching and applying a discount during reservation creation.
   * When false, the orchestrator skips the discount lookup and linking entirely.
   */
  shouldFetchDiscount(): boolean;

  /**
   * Build the partner notes string to attach to a reservation before it is created.
   * Each PMS encodes reservation context (pets, discounts, etc.) according to its own
   * conventions. Return null if this PMS does not use text-based partner notes.
   */
  buildPartnerNotes(context: ReservationNotesContext): string | null;

  // ========== RESERVATION NOTES ==========

  /**
   * Attach guest notes (special requests) to an existing PMS reservation.
   * Called after create or modify when the guest provides notes.
   *
   * Optional — only PMS services that support reservation notes implement this.
   */
  addReservationNotes?(
    externalId: string,
    noteData: AddReservationNotesRequest,
  ): Promise<void>;
}
