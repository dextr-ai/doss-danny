import { SessionType } from '../../dtos/enum/SessionType';
import { GetSingleRoomAvailabilityRequestParams } from './availability';

export interface CreateRoomReservationRequest {
  check_in: string;
  check_out: string;
  room_id: number | string;
  unit_group_id?: number;
  num_adults: number;
  session_type: SessionType;
  num_children?: number;
  num_pets?: number;
  customer_first_name: string;
  customer_address_state_or_province?: string;
  customer_address_postal_code?: string;
  customer_last_name: string;
  customer_phone_number: string;
  customer_email?: string;
  customer_special_request?: string;
  /** Rate code selected by the user (e.g. "BAR"). Used to fetch the quote for the exact rate. */
  rate_code?: string;
  /** Promo code the guest qualifies for (Cloudbeds `rate_code_config.promo_codes` only; ignored otherwise). */
  promo_code?: string;
  /** A specific room the guest asked for (e.g. "208"; Cloudbeds only). It must be free and of room_id's type. */
  requested_room_number?: string;
}

interface OccupantGroup {
  num_adults: number;
  num_children: number;
  num_pets?: number; // Optional number of pets for this occupant group
}

export interface PeoplePerRoom {
  [roomId: string]: OccupantGroup[];
}

export interface CreateMultiRoomReservationRequest {
  check_in: string;
  check_out: string;
  room_ids: number[];
  unit_group_ids?: number[];
  people_per_room: PeoplePerRoom;
  customer_first_name: string;
  customer_last_name: string;
  customer_phone_number: string;
  session_type: SessionType;
  customer_email?: string;
  customer_address_state_or_province?: string;
  customer_address_postal_code?: string;
  customer_special_request?: string;
  // An optional parameter needed for stayntouch pms
  rate_code?: string;
  /** Maps each room_id (as string) to the rate code selected by the user. */
  rate_codes_per_room?: Record<string, string>;
  /** Promo code the guest qualifies for (Cloudbeds `rate_code_config.promo_codes` only; ignored otherwise). */
  promo_code?: string;
}

export interface CreateWebRoomReservationRequest {
  business_id: string;
  check_in: string;
  check_out: string;
  room_ids: number[];
  unit_group_ids?: number[];
  people_per_room: PeoplePerRoom;
  customer_first_name: string;
  customer_last_name: string;
  customer_phone_number: string;
  customer_email: string;
  customer_address_state_or_province: string;
  customer_address_postal_code: string;
  // An optional parameter needed for stayntouch pms
  rate_code?: string;
  /** Maps each room_id (as string) to the rate code selected by the user. */
  rate_codes_per_room?: Record<string, string>;
}

export interface GetReservationDetailsRequest {
  booking_id?: string;
  last_digits_phone_number?: string;
  guest_name?: string;
  /** YYYY-MM-DD. Optional; when present, further narrows a guest_name lookup. */
  check_out_date?: string;
  /**
   * Last 4 characters of the reservation id. Optional; when present, further
   * narrows a guest_name (+ check_out_date) lookup.
   */
  reservation_id_last_four?: string;
  session_type: SessionType;
}

export interface GetDoorCodeRequest {
  /**
   * External / PMS confirmation number, or Daisy's own `BK...` id. Cloudbeds
   * hotels with `door_lock_config.source_of_truth = daisy` may leave it out
   * to look the caller's stay up by the caller ID.
   */
  booking_id?: string;
  guest_name?: string;
  /** YYYY-MM-DD. Required whenever guest_name is the lookup key. */
  check_out_date?: string;
  /**
   * Hotels with `door_lock_config.guest_verification = sms_code`: the
   * `verification_id` from `POST /daisy/guest-verification/send` whose code
   * `/check` accepted on this call (required: without it the answer is
   * `not_verified`). It decides the reservation; `booking_id` is then ignored.
   */
  verification_id?: string | null;
  session_type: SessionType;
}

/** `POST /daisy/guest-verification/send`. */
export interface SendGuestVerificationRequest {
  /** The reservation the agent found: the PMS reservation id, an OTA confirmation number, or Daisy's `BK...` id. */
  booking_id: string | number;
  /** The caller's "First Last"; must be a guest's on the reservation. */
  customer_name: string;
  /**
   * `sms` (the default, also for blank) or `email`: the code goes to that
   * contact on the reservation. Never send a destination (`email`,
   * `phone_number`, ...): any such field is refused.
   */
  channel?: string | null;
  /**
   * `door_code` (the default, also for blank): the stay must be live today.
   * `invoice`: it must have checked out (`/guest-verification/send-invoice`).
   */
  purpose?: string | null;
  session_type: SessionType;
}

/** `POST /daisy/reservation/note`. */
export interface AddReservationNoteRequest {
  /** The reservation the agent found: the PMS reservation id, an OTA confirmation number, or Daisy's `BK...` id. */
  booking_id: string | number;
  /** The caller's "First Last"; must be a guest's on the reservation. */
  customer_name: string;
  /** What the front desk should know, in a sentence or two; cut to 500 characters. */
  note: string;
  /** The hotel's agent name the note is signed with, a fixed tool parameter; default "Danny". */
  agent_name?: string | null;
  session_type: SessionType;
}

/**
 * `POST /daisy/reservation/guest-contact`: at least one of `phone`,
 * `use_caller_number` or `email`. Saved as a note for staff; the guest's
 * profile is never changed.
 */
export interface AddGuestContactRequest {
  /** The reservation the agent found: the PMS reservation id, an OTA confirmation number, or Daisy's `BK...` id. */
  booking_id: string | number;
  /** The caller's "First Last"; must be the main guest's on the reservation. */
  customer_name: string;
  /** The phone number the guest gave, as they said it. Voice tools may send a number. Not with `use_caller_number`. */
  phone?: string | number | null;
  /** True: the number the caller is calling or texting from. */
  use_caller_number?: boolean | null;
  /** The email address the guest gave. */
  email?: string | null;
  /** The hotel's agent name the note is signed with, a fixed tool parameter; default "Danny". */
  agent_name?: string | null;
  session_type: SessionType;
}

/** `POST /daisy/guest-verification/send-door-code`. */
export interface SendDoorCodeToGuestRequest {
  /** The `verification_id` this call passed `/check` with. */
  verification_id: string;
  /** `sms` (the default, also for blank) or `email`. */
  channel?: string | null;
  /**
   * `door_code` (the default, also for blank), or `parking_link`: the
   * hotel's parking registration link instead of the door code.
   */
  send?: string | null;
  /** Optional: the caller's "First Last", to prefer that guest's contact over the main guest's. */
  customer_name?: string | null;
  session_type: SessionType;
}

/**
 * `POST /daisy/guest-verification/send-invoice`. The invoice only ever goes
 * to the email on the reservation: any field naming a destination
 * (`email`, `to`, ...) is refused.
 */
export interface SendInvoiceToGuestRequest {
  /** The `verification_id` this call passed `/check` with (sent with `purpose: invoice`). */
  verification_id: string;
  session_type: SessionType;
}

/** `POST /daisy/escalation/emergency-phone-alert`. */
export interface SendEmergencyPhoneAlertRequest {
  /** What happened and where, in a few plain words; no phone numbers or codes. Optional: the manager is phoned without it. */
  summary?: string | null;
  session_type: SessionType;
}

/** `POST /daisy/escalation/urgent-phone-alert`. The callback number is the session's caller ID, never one in the body. */
export interface SendUrgentPhoneAlertRequest {
  /** What happened and where, in a few plain words; no codes. */
  summary: string;
  guest_name?: string | null;
  room?: string | null;
  /** The agent already tried a live transfer to the manager, and nobody answered. */
  transfer_attempted?: boolean | string | null;
  session_type: SessionType;
}

/** `POST /daisy/guest/loyalty`. The number looked up is the session's caller ID, never one in the body. */
export interface GetLoyalGuestRequest {
  /** Also find the caller's most recent completed stay ("same room as last time"). */
  include_last_stay?: boolean | string | null;
  session_type: SessionType;
}

/** `POST /daisy/guest-verification/check`. */
export interface CheckGuestVerificationRequest {
  /** What `/send` returned on this call. */
  verification_id: string;
  /** The 6 digits the caller read back; anything but digits is ignored. Voice tools may send a number. */
  code: string | number;
  session_type: SessionType;
}

export interface GetLockboxCodeRequest {
  /**
   * Optional: the reservation the agent found earlier in the call: the PMS
   * reservation id, an OTA confirmation number, or Daisy's own `BK...` id.
   * Voice tools may send it as a number. Without it (blank or null too),
   * Daisy finds tonight's reservation(s) by phone number instead.
   */
  booking_id?: string | number | null;
  /**
   * The caller's "First Last", required with `booking_id`; refused unless it
   * is a guest's on the reservation, and decides which of its rooms the
   * caller may have. Not used without `booking_id`.
   */
  customer_name?: string | null;
  /** Optional: answers for this one room; refused when it isn't the reservation's. */
  room_number?: string | number | null;
  /**
   * Without `booking_id`, optional: the phone number the caller says is on
   * the booking. Without it, the caller ID is used.
   */
  booking_phone?: string | number | null;
  /** Without `booking_id`: the caller's last name, needed with a `booking_phone` that isn't the caller ID. */
  last_name?: string | null;
  session_type: SessionType;
}

/**
 * `POST /daisy/lockbox-code/by-name`: everything as the caller said it,
 * never from a reservation lookup. `name`, or (older tools) `last_name`
 * and/or `caller_first_name`, is required.
 */
export interface GetLockboxCodeByNameRequest {
  /** The name the booking is under (the caller's, or the person who booked), as heard. */
  name?: string | null;
  /** Optional: the stay's check-out date, YYYY-MM-DD, to narrow several matches. */
  check_out_date?: string | null;
  /** Older tools: the last name the booking is under. */
  last_name?: string | null;
  /** Older tools: the caller's own first name. */
  caller_first_name?: string | null;
  /** Older tools: the caller's own last name, when it isn't the booking's. */
  caller_last_name?: string | null;
  /** Optional: answers for this one room; refused when it isn't one of the caller's. */
  room_number?: string | number | null;
  session_type: SessionType;
}

export interface GetReservationStatusInWordsRequest {
  booking_id: string;
}

export interface CancelReservationRequest {
  booking_id: string;
  reason?: string;
}

export interface ModifyRoomReservationRequest {
  booking_id: string;
  check_in: string;
  check_out: string;
  caller_phone_number: string;
  new_room_type_id?: number | string;
  new_rate_code?: string;
  room_changed?: boolean;
  num_pets_to_add?: number;
  customer_special_request?: string;
}

export interface CheckModificationAvailabilityRequest extends GetSingleRoomAvailabilityRequestParams {
  booking_id: string;
}

export interface CheckSisterPropertyAvailabilityRequest {
  start_date: string;
  end_date: string;
  num_adults: number;
  num_children?: number;
  num_pets?: number;
}

import { PaginationQueryParams } from './common';

export interface GetHotelReservationListQueryParams extends PaginationQueryParams {
  search?: string;
  channel?: string; // Comma-separated values: SMS,CALL,CHAT,WEB
  status?: string; // Comma-separated values: ACTIVE,CANCELLED
}
