/**
 * Payment configuration types for hotels
 */

import { AuthorizeNetConfig } from '../authorizeNet/types';
import { CloudbedsPaymentSdkConfig } from '../cloudbeds/types';
import { SessionType } from '../dtos/enum/SessionType';
import { DiscountType } from './discount';
import { PetFeeStrategyType } from './petFeeStrategy';
import { PlatformFeeSettings } from './platformFeeSettings';

export interface PaymentConfiguration {
  /**
   * Number of days before check-in when auto-charge should occur
   * @example 1 - Auto-charge 1 day before check-in
   */
  auto_charge_days_before?: number | null;

  /**
   * Time of day when auto-charge should occur (24-hour format HH:MM:SS)
   * @example "18:00:00" - Auto-charge at 6:00 PM
   */
  auto_charge_time?: string | null;

  /**
   * Max number of retry attempts for Shift4 auto-charge before giving up.
   * Cron runs every 5 minutes, so 3 retries ≈ 15 minutes of attempts.
   * @default 3
   */
  auto_charge_max_retries?: number | null;

  /**
   * Cloudbeds SDK hotels only: charge each room's Cloudbeds balance to the
   * guest's card as soon as the card is attached, instead of leaving the
   * charge to the hotel. Off (null/false) keeps the card-only capture.
   */
  charge_at_booking?: boolean | null;
}

/**
 * Per-hotel 3D Secure (3DS) configuration. Applies to Shift4 card
 * authorizations only. A null column or `enabled: false` disables 3DS.
 */
export interface ThreeDSConfig {
  enabled: boolean;
}

export interface SameDayBookingConfiguration {
  cutoff_time: string; // should be in HH:MM format. This check should happen before all other checks
  allow_same_day_checkin: boolean; // if false, do not allow same-day bookings
  transfer_to_manager_for_same_day: boolean; // if true, and if same-day bookings are allowed, transfer same-day bookings to manager
}

export interface RoomConfig {
  room_number: string;
  door_code: string;
}

export interface CheckInCheckOutConfiguration {
  check_in: string; // HH:MM format, e.g., "15:00"
  check_out: string; // HH:MM format, e.g., "11:00"
}

export interface OnboardingSmsConfiguration {
  enabled: boolean;
  message_template: string;
  days_before_check_in?: number; // Number of days before check-in to send SMS (default: 1)
  check_in_time?: string;
  check_out_time?: string;
  contact_phone?: string;
  urgent_contact_phone?: string;
  room_config: Record<string, RoomConfig>; // Maps unit_group_id to room details
}

export interface LastDailyMessage {
  message_id: number | string;
  date: string; // YYYY-MM-DD format in hotel's timezone
}

export interface DiscountSettings {
  expiry_days: number;
  note: string;
  discount_type: DiscountType;
  discount_value: number;
}

export interface CancellationPolicy {
  cancellation_deadline_days: number;
}

/**
 * Policy when reservation check-in is beyond the configured date offset (e.g. 6 months out).
 * - ESCALATE_TO_MANAGER: do not check availability; ask guest to contact manager.
 * - NOT_ALLOWED: do not allow; reservation is not possible.
 */
export enum ReservationDatePolicyType {
  ESCALATE_TO_MANAGER = 'escalate_to_manager',
  NOT_ALLOWED = 'not_allowed',
}

/**
 * Reservation-by-date policy: block or escalate bookings when check-in is more than
 * date_offset_days in the future (e.g. 180 = 6 months). Skip availability check and
 * return a clear error so a manager request can be created.
 */
export interface ReservationDatePolicy {
  /** Max days from today that the system will handle; beyond this, policy applies. e.g. 180 = 6 months. */
  date_offset_days: number;
  /** What to do when check-in is beyond date_offset_days. */
  reservation_policy: ReservationDatePolicyType;
}

/**
 * Hotel configuration metadata for terms & conditions and policy signature.
 * Used for review-payment flow: terms to display and whether guest must sign.
 */
export interface TermsAndPolicyConfig {
  terms_and_conditions?: string[];
  enable_policy_signature?: boolean;
}

/** An inclusive range of nights (YYYY-MM-DD) where a length-of-stay rule is skipped. */
export interface ExcludedNightRange {
  start_date: string;
  end_date: string;
}

export interface LengthOfStayDiscountRule {
  /**
   * Room types this rule applies to. Omitted or empty array = all room types.
   * @example [101, 102]
   */
  unit_group_ids?: number[];

  /**
   * Minimum guest count (inclusive) for this rule to apply.
   * Omitted = no lower bound.
   * @example 1
   */
  min_occupancy?: number;

  /**
   * Maximum guest count (inclusive) for this rule to apply.
   * Omit or set to null for an open-ended upper bound (e.g. 3+ guests).
   * @example 2
   */
  max_occupancy?: number | null;

  /**
   * Minimum number of nights (inclusive) for this rule to apply.
   * @example 2
   */
  min_nights: number;

  /**
   * Maximum number of nights (inclusive) for this rule to apply.
   * Omit or set to null for an open-ended upper bound (e.g. 15+ nights).
   * @example 14
   */
  max_nights: number | null;

  /**
   * Days of the week (0 = Sunday … 6 = Saturday) every night of the stay must
   * fall on for this rule to apply. A night is named by the date it starts.
   * Omitted or empty array = any day.
   * @example [0, 1, 2, 3, 4] // midweek: Sunday–Thursday nights only
   */
  stay_days_of_week?: number[];

  /**
   * Date ranges (inclusive, YYYY-MM-DD) whose nights are never discounted. A
   * night is named by the date it starts. The other nights of the stay are
   * matched on their own: min_nights, max_nights and stay_days_of_week count
   * only those nights, and the percentage comes off only those nights (from
   * rate_for_date_list). A stay with no other nights gets no discount. FLAT
   * rules are skipped for a stay that has an excluded night.
   * Omitted or empty array = no excluded dates.
   * @example [{ start_date: '2027-05-28', end_date: '2027-05-30' }] // Memorial Day weekend
   */
  excluded_night_ranges?: ExcludedNightRange[];

  /**
   * Maximum length of the whole stay (inclusive), counting excluded nights.
   * Use it to keep long stays (e.g. a weekly rate) out of a rule when
   * excluded nights would otherwise bring the counted nights into range.
   * Omit or set to null for no limit.
   * @example 6
   */
  max_stay_nights?: number | null;

  /**
   * Whether the discount_value is a flat amount or a percentage of the total.
   */
  discount_type: DiscountType;

  /**
   * The discount amount. Interpreted as a percentage (0–100) when discount_type
   * is PERCENTAGE, or as a flat monetary value when discount_type is FLAT.
   * @example 10
   */
  discount_value: number;
}

/**
 * Length-of-stay discount policy. Rules are evaluated in order and the first
 * matching rule is applied to the reservation total. Each rule can optionally
 * be scoped by unit_group_ids and occupancy range in addition to night count.
 */
export interface LengthOfStayDiscountPolicy {
  enabled: boolean;
  rules: LengthOfStayDiscountRule[];
}

/**
 * Deposit type for initial amount to collect.
 * - FIRST_NIGHT_PLUS_TAX: charge first night rate + proportional tax (e.g. for 1–2 night stays).
 * - FIRST_NIGHT_PLUS_TAX_PLUS_FEE: charge first night rate + tax + fees.
 * - PERCENTAGE: charge a percentage of the total (e.g. 50 means 50%).
 * - FLAT: charge a fixed flat amount.
 */
export enum DepositType {
  FIRST_NIGHT_PLUS_TAX = 'first_night_plus_tax',
  FIRST_NIGHT_PLUS_TAX_PLUS_FEE = 'first_night_plus_tax_plus_fee',
  PERCENTAGE = 'percentage',
  FLAT = 'flat',
}

/**
 * One tier of the initial deposit policy. First matching tier by night count is applied.
 */
export interface InitialDepositTier {
  /** Minimum nights (inclusive) for this tier. */
  min_nights: number;
  /** Maximum nights (inclusive). Omit or null = open-ended (e.g. 3+). */
  max_nights?: number | null;
  /** How to compute the initial amount. */
  deposit_type: DepositType;
  /**
   * Numeric value used by the deposit_type:
   * - PERCENTAGE: percentage of total_amount to collect (e.g. 50 = 50%).
   * - FLAT: fixed amount to collect in the hotel's currency.
   */
  value?: number;
}

/**
 * Initial deposit policy: how much to collect upfront based on length of stay.
 * Tiers are evaluated in order; first matching tier sets amountCharged.
 */
export interface InitialDepositPolicy {
  enabled: boolean;
  tiers: InitialDepositTier[];
}

/**
 * Returns true when the matching deposit tier for the given stay length
 * would collect the full reservation amount upfront (PERCENTAGE 100).
 * Used to decide between immediate charge vs autocharge on modification.
 */
export function isFullPaymentPolicy(
  policy: InitialDepositPolicy | null | undefined,
  nights: number,
): boolean {
  if (!policy?.enabled || !policy.tiers?.length) return false;
  const matched = policy.tiers.find((t) => {
    const meetsMin = nights >= t.min_nights;
    const meetsMax = t.max_nights == null || nights <= t.max_nights;
    return meetsMin && meetsMax;
  });
  if (!matched) return false;
  return (
    matched.deposit_type === DepositType.PERCENTAGE && matched.value === 100
  );
}

/**
 * PMS rate code configuration for a hotel.
 * - allowed: rate codes (uppercase) that are surfaced to the agent / allowed for booking.
 *   Other rate codes returned by the PMS are ignored to reduce information overflow.
 * - full_deposit: rate codes (uppercase) for which the full reservation amount must be
 *   collected upfront as the initial deposit (e.g. advance-purchase rates like ADVP on
 *   Stayntouch). Bypasses the hotel's tiered initial_deposit_policy. On Cloudbeds
 *   (with public_rate_plans) these are rate plan names, matched like
 *   include_rate_plans; the guest can't cancel such a booking through Daisy.
 * - public_rate_plans (Cloudbeds only): quote and book, per room type,
 *   the cheapest rate plan the hotel's website sells for the whole stay (plans
 *   without a promo code), instead of always the plan named "default".
 * - exclude_rate_plans (Cloudbeds only): public rate plan names never to quote
 *   (case-insensitive), e.g. a pricier package or a non-refundable plan.
 * - promo_codes (Cloudbeds only, with public_rate_plans):
 *   promo codes the agent may apply when the guest qualifies (e.g. ["APP10"]);
 *   the guest gets the lower of the code's plan and the best public plan.
 *   Any other code is ignored.
 * - include_rate_plans (Cloudbeds only, with public_rate_plans): the only
 *   public rate plans to quote; the default plan still gives standard_total.
 *   Names match case-insensitively, ignoring surrounding and repeated spaces.
 * - quote_all_rate_plans (Cloudbeds only, with public_rate_plans): quote every
 *   plan that can be booked for the stay, each with its own price, and book
 *   only the plan the guest names (`rate_code`), never another one.
 * - exclude_tax_fee_ids (Cloudbeds only): "tax:<taxID>" / "fee:<feeID>" entries
 *   Daisy never adds to a quote, for a tax Cloudbeds lists as active but
 *   doesn't charge. Typed because a tax and a fee can share an id number.
 * - include_tax_fee_ids (Cloudbeds only): the same typed entries Daisy adds
 *   to a quote although Cloudbeds lists them for products only, for a tax the
 *   property's folios and booking engine charge on rooms (Camp Hideaway
 *   Spicewood's sales tax). Exclusive taxes and fees only.
 * - tax_rounding (Cloudbeds only): how each tax/fee line comes to the cent,
 *   as the property's folios show: 'truncate' (default) or 'nearest'.
 * - book_without_payment (Mews only): rates an email guest books
 *   straight into Mews with no payment and no link, once they confirm the
 *   stay in writing (`CONFIRM_WITHOUT_PAYMENT`). `rates` matches a rate's
 *   short name, id or name. `send_mews_confirmation_email`
 *   lets Mews send its own confirmation (with online check-in) for them.
 */
export interface RateCodeConfig {
  allowed?: string[];
  full_deposit?: string[];
  public_rate_plans?: boolean;
  exclude_rate_plans?: string[];
  promo_codes?: string[];
  include_rate_plans?: string[];
  quote_all_rate_plans?: boolean;
  exclude_tax_fee_ids?: string[];
  include_tax_fee_ids?: string[];
  tax_rounding?: CloudbedsTaxRounding;
  book_without_payment?: BookWithoutPaymentConfig;
}

export interface BookWithoutPaymentConfig {
  rates: string[];
  send_mews_confirmation_email?: boolean;
}

export type CloudbedsTaxRounding = 'truncate' | 'nearest';

export interface CallForwardingTimeRange {
  start: string; // "HH:MM" 24h format in hotel timezone
  end: string; // "HH:MM" 24h format; if end < start, range spans midnight
}

export interface CallForwardingRuleConditions {
  days_of_week?: number[]; // 0=Sun, 1=Mon, ..., 6=Sat
  specific_dates?: string[]; // ISO date strings: "2025-12-25"
  time_range?: CallForwardingTimeRange;
}

export interface CallForwardingRule {
  id: string; // UUID for management via API
  priority: number; // higher number = higher precedence
  phone_number: string; // E.164 format
  label?: string; // e.g. "Weekend Night Manager"
  conditions: CallForwardingRuleConditions;
  enabled: boolean;
}

/** `call_forwarding_configuration.transfer_fallback.message`: at most this many characters (Vapi's limit for transfer messages). */
export const TRANSFER_FALLBACK_MESSAGE_MAX = 1000;

/**
 * `call_forwarding_configuration.transfer_fallback`: what happens when the
 * manager doesn't pick up a transfer. Off unless `enabled` is true: the call is
 * handed to the manager's number and ends if nobody answers. On: the guest is
 * held while Vapi calls the manager, and a failed attempt (no answer, busy,
 * voicemail, declined) brings the guest back to the assistant, which says
 * `message` and keeps the call going. It applies whichever number the transfer
 * goes to (a rule, `default_phone_number` or the legacy env config).
 */
export interface CallForwardingTransferFallback {
  enabled: boolean;
  /** Said to the guest after a failed transfer; a default is used when blank. */
  message?: string | null;
}

/** `call_forwarding_configuration.emergency_phone_alert.message`: at most this many characters. */
export const EMERGENCY_PHONE_ALERT_MESSAGE_MAX = 600;
/** The placeholder a custom alert message must contain: the guest's report. */
export const EMERGENCY_PHONE_ALERT_SUMMARY_PLACEHOLDER = '{summary}';
/** Replaced with the hotel's name in the alert message. */
export const EMERGENCY_PHONE_ALERT_HOTEL_PLACEHOLDER = '{hotel_name}';

/**
 * `call_forwarding_configuration.emergency_phone_alert`: after a life-safety
 * handoff, `POST /daisy/escalation/emergency-phone-alert` phones the manager
 * on duty (the number a transfer would ring now) from the hotel's own AI
 * number and reads out a short alert. Off unless `enabled` is true.
 */
export interface EmergencyPhoneAlertConfiguration {
  enabled: boolean;
  /**
   * What the manager hears, with `{hotel_name}` and `{summary}` filled in;
   * must contain `{summary}`. Missing or null: Daisy's default alert.
   */
  message?: string | null;
  /**
   * The VAPI Phone Number id of the hotel's AI number. Missing or null: Daisy
   * looks it up in VAPI by `hotels.assistant_phone_number`.
   */
  phone_number_id?: string | null;
}

/** `call_forwarding_configuration.same_day_booking_phone_alert.message`: at most this many characters. */
export const SAME_DAY_BOOKING_PHONE_ALERT_MESSAGE_MAX = 600;
/** Replaced with the main guest's name in the same-day booking alert. */
export const SAME_DAY_BOOKING_PHONE_ALERT_GUEST_PLACEHOLDER = '{guest_name}';
/** Replaced with the booked room type(s) in the same-day booking alert. */
export const SAME_DAY_BOOKING_PHONE_ALERT_ROOM_TYPE_PLACEHOLDER = '{room_type}';
/** When the same-day booking alert phones, unless the hotel sets `time_range`. */
export const SAME_DAY_BOOKING_PHONE_ALERT_DEFAULT_HOURS: CallForwardingTimeRange =
  { start: '12:00', end: '17:00' };

/**
 * `call_forwarding_configuration.same_day_booking_phone_alert`: when a
 * booking whose stay starts today (hotel time) is confirmed within
 * `time_range`, Daisy phones the manager on duty (the number a transfer would
 * ring now) from the hotel's own AI number with a short recorded message, as
 * well as posting the booking in the hotel's alerts channel. Off unless
 * `enabled` is true.
 */
export interface SameDayBookingPhoneAlertConfiguration {
  enabled: boolean;
  /**
   * What the manager hears, with `{hotel_name}`, `{guest_name}` and
   * `{room_type}` filled in. Missing or null: Daisy's default message.
   */
  message?: string | null;
  /**
   * Hotel-local hours in which a same-day booking phones the manager (`end`
   * excluded). Missing or null: {@link SAME_DAY_BOOKING_PHONE_ALERT_DEFAULT_HOURS}.
   */
  time_range?: CallForwardingTimeRange | null;
  /**
   * The VAPI Phone Number id of the hotel's AI number. Missing or null: Daisy
   * looks it up in VAPI by `hotels.assistant_phone_number`.
   */
  phone_number_id?: string | null;
}

/** `call_forwarding_configuration.urgent_alert.backup_contacts`: at most this many people. */
export const URGENT_ALERT_BACKUP_CONTACTS_MAX = 3;
/**
 * Calls to the manager on duty, and to the other area's manager, in the first
 * round, unless the hotel sets `manager_attempts`.
 */
export const URGENT_ALERT_DEFAULT_MANAGER_ATTEMPTS = 2;
export const URGENT_ALERT_MAX_MANAGER_ATTEMPTS = 5;
/** Minutes between rounds, unless the hotel sets `retry_minutes`. */
export const URGENT_ALERT_DEFAULT_RETRY_MINUTES = 10;
/** After this many minutes with no one confirming, Daisy stops and says so in the alerts channel. */
export const URGENT_ALERT_DEFAULT_MAX_MINUTES = 120;

/**
 * `call_forwarding_configuration.urgent_alert`: when the agent reports an
 * urgent problem nobody could take live (a guest locked out, a safety issue,
 * a guest who can't get in) with `POST /daisy/escalation/urgent-phone-alert`,
 * Daisy keeps phoning until a person confirms:
 *
 * 1. the manager on duty (whoever a transfer would ring now), up to
 *    `manager_attempts` calls, counting the agent's unanswered transfer;
 * 2. with `other_area_hotel_id`, the manager on duty at that hotel (a hotel
 *    in the group's other area), up to `manager_attempts` calls;
 * 3. each backup contact once, in order;
 * 4. every `retry_minutes`, each of them once more.
 *
 * Each person gets a text with the guest's name, room and callback number
 * alongside their first call of a round. A person confirms by pressing 1 on
 * an alert call, or by moving the escalation out of OPEN (✅ in the alerts
 * channel, the dashboard or the API). Off unless `enabled` is true.
 */
export interface UrgentAlertConfiguration {
  enabled: boolean;
  /**
   * A hotel of the same group in another area. Its manager on duty, as its own
   * transfer rules name them at that moment, is called after this hotel's.
   */
  other_area_hotel_id?: string | null;
  /** Phoned, in order, after the managers. */
  backup_contacts?: UrgentAlertContact[] | null;
  /** Default {@link URGENT_ALERT_DEFAULT_MANAGER_ATTEMPTS}. */
  manager_attempts?: number | null;
  /** Default {@link URGENT_ALERT_DEFAULT_RETRY_MINUTES}. */
  retry_minutes?: number | null;
  /** Default {@link URGENT_ALERT_DEFAULT_MAX_MINUTES}. */
  max_minutes?: number | null;
}

export interface UrgentAlertContact {
  /** e.g. "Heather Hunter": posted in the alerts channel, never said to a guest. */
  name: string;
  phone_number: string; // E.164
}

/** `call_forwarding_configuration.business_inquiry_sms.to`: at most this many staff numbers. */
export const BUSINESS_INQUIRY_SMS_RECIPIENTS_MAX = 5;

/**
 * `call_forwarding_configuration.business_inquiry_sms`: staff numbers that get
 * a short text for each business inquiry (partnership, vendor, sponsorship,
 * advertising) the agent records with `POST /escalations/business-inquiry`.
 * Off unless `enabled` is true. Independent of call forwarding itself: it is
 * kept when the forwarding settings are updated, and works with forwarding off.
 */
export interface BusinessInquirySmsConfiguration {
  enabled: boolean;
  /** E.164 numbers, e.g. +18285550100. */
  to: string[];
}

/** `call_forwarding_configuration.loyal_guest.min_stays` when not set (Gather's "3 or more stays"). */
export const LOYAL_GUEST_DEFAULT_MIN_STAYS = 3;
export const LOYAL_GUEST_MAX_MIN_STAYS = 100;

/**
 * `call_forwarding_configuration.loyal_guest`: `POST /daisy/guest/loyalty`
 * counts the caller's past stays by their own phone number, at this hotel and
 * its sister hotels, so the agent can welcome a regular guest back, and finds
 * their most recent stay when they ask for the same room. Off unless
 * `enabled` is true; the hotel's PMS must list stays by phone (Cloudbeds).
 * Independent of call forwarding itself, like `business_inquiry_sms`.
 */
export interface LoyalGuestConfiguration {
  enabled: boolean;
  /** Stays from which a caller is a loyal guest. Default {@link LOYAL_GUEST_DEFAULT_MIN_STAYS}. */
  min_stays?: number | null;
  /**
   * Daisy `hotels.id` of the group's hotels whose stays count too, each read
   * with its own PMS connection (as cross-sell reads a sister hotel). This
   * hotel's own id may be listed and is skipped, so one list fits every hotel
   * of a group. Missing or empty: this hotel only. At most
   * {@link MAX_SISTER_PROPERTIES}.
   */
  sister_hotel_ids?: string[] | null;
  /** Count a stay the guest is checked in for now. Default true. */
  include_current_stay?: boolean | null;
}

/** `call_forwarding_configuration.named_contacts`: at most this many people. */
export const NAMED_CONTACTS_MAX = 10;
/** `call_forwarding_configuration.named_contacts[].name`: at most this many characters. */
export const NAMED_CONTACT_NAME_MAX = 100;
/**
 * The Vapi Function tool that transfers to a named contact: this name, or
 * this name followed by `_` and a suffix (e.g. `transferToNamedStaff_gather_prod`).
 */
export const NAMED_STAFF_TRANSFER_TOOL_NAME = 'transferToNamedStaff';
/** The {@link NAMED_STAFF_TRANSFER_TOOL_NAME} argument the agent fills with the requested person's `key`. */
export const NAMED_CONTACT_TOOL_ARGUMENT = 'staff_name';

/**
 * `call_forwarding_configuration.named_contacts[]`: someone a caller can ask
 * for by name. When the agent calls the {@link NAMED_STAFF_TRANSFER_TOOL_NAME}
 * Function tool with a {@link NAMED_CONTACT_TOOL_ARGUMENT} that matches
 * exactly one enabled contact's `key` or `name` (case and spacing ignored),
 * Daisy transfers the call to `phone_number`. Any other name transfers
 * nobody: the agent is told to take a message instead, so a caller's words
 * can only ever reach a configured number. The manager transfer is not
 * affected. Independent of `enabled`, like `business_inquiry_sms`.
 */
export interface CallForwardingNamedContact {
  /** What the agent passes, e.g. "heather". Lowercase letters, digits, `_` and `-`. */
  key: string;
  /** e.g. "Heather Hunter". Also matched, whole. */
  name: string;
  phone_number: string; // E.164
  enabled: boolean;
  /**
   * Said after an unanswered transfer to this person when `transfer_fallback`
   * is on. Missing or blank: `transfer_fallback.message`, else Daisy's default.
   */
  fallback_message?: string | null;
}

export interface CallForwardingConfiguration {
  enabled: boolean;
  default_phone_number: string; // fallback when no rule matches (E.164)
  rules: CallForwardingRule[];
  transfer_fallback?: CallForwardingTransferFallback | null;
  /** Missing, null or empty: the named staff transfer connects nobody. */
  named_contacts?: CallForwardingNamedContact[] | null;
  /** Missing, null or not enabled: no phone alert, only the written handoff. */
  emergency_phone_alert?: EmergencyPhoneAlertConfiguration | null;
  /** Missing, null or not enabled: same-day bookings are only posted in the alerts channel. */
  same_day_booking_phone_alert?: SameDayBookingPhoneAlertConfiguration | null;
  business_inquiry_sms?: BusinessInquirySmsConfiguration | null;
  /** Missing, null or not enabled: no stay count, every caller is greeted alike. */
  loyal_guest?: LoyalGuestConfiguration | null;
  /** Missing, null or not enabled: an urgent report is only the written handoff. */
  urgent_alert?: UrgentAlertConfiguration | null;
}

/**
 * Door lock configuration: controls where door codes are resolved from.
 * - DAISY: resolve directly within Daisy (PMS-specific logic).
 * - ALFRED: use existing Alfred door code path.
 */
export enum DoorLockSourceOfTruth {
  DAISY = 'daisy',
  ALFRED = 'alfred',
}

export enum LockboxLogProvider {
  /** The hotel's own Excel workbook, shared from their Dropbox with Dextr's Dropbox account. */
  DROPBOX_EXCEL = 'dropbox_excel',
}

/** What `POST /daisy/lockbox-code` does for a reservation that still owes a balance. */
export enum LockboxBalancePolicy {
  /** No code (`balance_due`): staff collect the balance first. The default. */
  REFUSE = 'refuse',
  /** The code anyway: staff collect the balance later, as the box's NOTES can tell the guest. */
  ALLOW_WITH_NOTE = 'allow_with_note',
}

/**
 * Where a hotel keeps its lockbox assignment log, read by
 * `POST /daisy/lockbox-code` for a reservation it first checks live in the
 * hotel's PMS (Cloudbeds hotels only). Workbook layout, reservation check,
 * matching and date rules: README/lockbox/dropbox-excel-lockbox.md.
 */
export interface LockboxLogConfig {
  provider: LockboxLogProvider;
  /** Dropbox shared link to the workbook, exactly as Dropbox issued it. */
  shared_link: string;
}

/** `door_lock_config.code_sms.instructions`: at most this many characters. */
export const CODE_SMS_INSTRUCTIONS_MAX = 500;

/**
 * `door_lock_config.code_sms`: whether a lockbox code (`POST
 * /daisy/lockbox-code`) or Cloudbeds door code (`POST
 * /daisy/reservation/door-code`) given on a phone call is also texted to the
 * number the guest is calling from. Off unless `enabled` is true.
 */
export interface CodeSmsConfig {
  enabled: boolean;
  /** Added at the end of the text, e.g. where the lockboxes are. */
  instructions?: string | null;
}

/**
 * `door_lock_config.guest_verification`: how a Cloudbeds door code caller
 * (`POST /daisy/reservation/door-code`, `source_of_truth = daisy`) proves
 * they are a guest on the stay.
 */
export enum GuestVerificationMethod {
  /** The caller ID must be a guest's phone on the reservation. The default. */
  CALLER_ID = 'caller_id',
  /**
   * The caller reads back a one-time 6-digit code that Daisy texts to the
   * guest's mobile number on the reservation (`POST
   * /daisy/guest-verification/send` and `/check`). The caller ID isn't used.
   */
  SMS_CODE = 'sms_code',
}

/** `door_lock_config.room_number_overrides`: rooms per hotel, and name / room-number lengths. */
export const ROOM_NUMBER_OVERRIDES_MAX = 200;
export const ROOM_NUMBER_OVERRIDE_NAME_MAX = 100;
export const ROOM_NUMBER_OVERRIDE_VALUE_MAX = 20;

/**
 * `hotel_configurations.slack_configuration` — the Slack workspace a hotel
 * installed the Daisy bot into. Written only by the Slack OAuth callback.
 * `botToken` is AES-256-GCM encrypted (iv:authTag:ciphertext hex).
 */
export interface SlackConfiguration {
  botToken: string;
  teamId: string;
  teamName?: string;
  botUserId: string;
  scopes?: string[];
  installedAt: string;
  /** Set when Slack reports the app uninstalled or the token revoked; cleared by a new install. */
  disabledAt?: string | null;
}

export interface DoorLockConfig {
  source_of_truth?: DoorLockSourceOfTruth;
  /** Shortcode of the Cloudbeds custom field that holds the door lock code (legacy/RemoteLock path). */
  door_lock_custom_field?: string;
  lockbox_log?: LockboxLogConfig | null;
  /**
   * PMS room name → the room number staff write in the lockbox log, for rooms
   * whose name doesn't end in that number (The Marlo's "Freya Accessible King
   * Retreat" is room 19). Names match after trimming, ignoring case. Read by
   * `POST /daisy/lockbox-code` only: README/lockbox/dropbox-excel-lockbox.md.
   */
  room_number_overrides?: Record<string, string> | null;
  /** Read by `POST /daisy/lockbox-code` only. Missing, null or unknown: `refuse`. */
  lockbox_balance_policy?: LockboxBalancePolicy | null;
  /** Missing, null or not enabled: codes are only read out, never texted. */
  code_sms?: CodeSmsConfig | null;
  /** Cloudbeds door codes only. Missing, null or unknown: `caller_id`. */
  guest_verification?: GuestVerificationMethod | null;
  /**
   * Hotels with `guest_verification = sms_code`: the check's code (`POST
   * /daisy/guest-verification/send` with `channel: email`) and, after a
   * passed check, the door code (`POST
   * /daisy/guest-verification/send-door-code` with `channel: email`) may be
   * emailed to the guest email on the reservation, for a guest whose phone
   * can't get texts. Missing, null or not true: text only.
   */
  email_enabled?: boolean | null;
  /**
   * Hotels with `guest_verification = sms_code`: the text agent's sessions
   * (`SMS`, `CHAT`, `EMAIL`) in which the door-code check may run and the
   * door code may then be sent in writing. Calls always may. Missing, null
   * or empty: calls only. A text session never gets the code in the
   * conversation itself (`send_in_writing`).
   */
  text_session_types?: SessionType[] | null;
  /**
   * Hotels with `guest_verification = sms_code`: the hotel's vehicle
   * registration page, sent after a passed door-code check (`POST
   * /daisy/guest-verification/send-door-code` with `send: parking_link`) to
   * the guest's mobile or email on the reservation, never read out or
   * written in a conversation. Missing or null: the hotel has no
   * registration, and the route answers `no_parking_link`.
   */
  parking_registration_url?: string | null;
}

/** `door_lock_config.parking_registration_url`: at most this many characters. */
export const PARKING_REGISTRATION_URL_MAX = 500;

export interface EscalationReportConfiguration {
  period_hours: number; // look-back window for open escalations in report
  reporting_time: string; // "HH:mm" in hotel local timezone, e.g. "19:00"
  cron_window_minutes: number; // Lambda cadence — must match EventBridge schedule (e.g. 15 or 30)
  reminder_delay_minutes: number; // min gap between reminders per escalation; should be >= cron_window_minutes
  reminder_resend_count: number; // max number of reminders per escalation
  allowed_emojis: string[]; // emojis that mark an escalation as DONE, e.g. ["👍", "✅"]
}

/**
 * Per-hotel blocked source codes, grouped by action.
 * Codes not listed in either array are treated as direct (Danny may cancel/modify).
 */
export interface SourceCodeCancellationRules {
  block_ota?: string[];
  transfer_to_desk?: string[];
}

export interface HotelConfigurationTypes {
  payment_configuration?: PaymentConfiguration | null;
  same_day_booking_configuration?: SameDayBookingConfiguration | null;
  reservation_date_policy?: ReservationDatePolicy | null;
  room_config?: RoomConfig | null;
  onboarding_sms_configuration?: OnboardingSmsConfiguration | null;
  last_daily_message?: LastDailyMessage | null;
  discount_settings?: DiscountSettings | null;
  cancellation_policy?: CancellationPolicy | null;
  platform_fee_settings?: PlatformFeeSettings | null;
  sms_agent_enabled?: boolean | null;
  negative_sentiment_followup_enabled?: boolean | null;
  length_of_stay_discount_policy?: LengthOfStayDiscountPolicy | null;
  initial_deposit_policy?: InitialDepositPolicy | null;
  terms_and_policy_config?: TermsAndPolicyConfig | null;
}

export type ThresholdOccupancyMode = 'requested' | 'default';

export interface FollowupPaymentLinkConfiguration {
  enabled: boolean;
  threshold_check_enabled: boolean;
  min_available_rooms_threshold: number;
  threshold_occupancy_mode: ThresholdOccupancyMode;
}

/**
 * Tells the hotel when a guest's booking link expires unpaid. Each channel is
 * optional; turning it on needs at least one.
 */
export interface PaymentLinkExpiryNotificationConfig {
  enabled: boolean;
  /** Email to this address (e.g. hotel ops manager). */
  recipient_email?: string;
  /** CC email addresses. */
  cc_emails?: string[];
  /** Post an escalation in the hotel's alerts chat, like a guest message. */
  send_escalation?: boolean;
}

/**
 * An email copy of every message the agent takes for the hotel (calls, texts,
 * web chat), on top of the post in the hotel's alerts chat. Email
 * conversations are left out: they already live in the hotel's inbox.
 */
export interface MessageEmailCopyConfig {
  enabled: boolean;
  /** The inbox the copies go to (e.g. reception). */
  recipient_email: string;
  /** CC email addresses. */
  cc_emails?: string[];
}

/** Guest memory: the agents remember a returning guest at this hotel by their phone number. */
export interface GuestMemoryConfig {
  enabled: boolean;
  /** Greet a returning guest by first name when we know it. Defaults to true. */
  greet_by_name?: boolean;
  /** A memory is deleted once the guest has been silent this many days. Defaults to 365. */
  retention_days?: number;
  /**
   * The VAPI assistant that answers the hotel's calls once its phone number asks Daisy which
   * assistant to use (VAPI `assistant-request`), so the memory reaches the first sentence.
   */
  voice_assistant_id?: string | null;
}

export interface PetFeeRoomTypeRule {
  room_type_ids: string[];
  strategy: PetFeeStrategyType;
  fee_amount: number;
  max_pets_per_room?: number;
}

export interface PetFeeConfiguration {
  strategy: PetFeeStrategyType;
  fee_amount: number;
  max_pets_per_room?: number;
  discounted_fee_amount?: number;
  discounted_unit_group_ids?: number[];
  room_type_overrides?: PetFeeRoomTypeRule[];
  mews_pet_product_id?: string;
  /** Cloudbeds `itemID` of the pet fee item, for a hotel whose item isn't named "Pet Fee". */
  cloudbeds_item_id?: string;
}

/**
 * Pet policy configuration for a hotel.
 * Stores the list of unit group IDs that explicitly allow pets.
 * Any unit group ID not in this list is treated as not pet-friendly.
 *
 * Used to filter availability results: when num_pets > 0, only rooms
 * whose unit_group_id appears in pet_friendly_unit_group_ids are returned.
 */
export interface PetPolicyConfiguration {
  pet_friendly_unit_group_ids: number[];
}

export interface TwilioConfiguration {
  twilioAccountSid: string;
  twilioAuthToken: string;
}

/**
 * `hotel_configurations.external_auth_config` — service credentials for a hotel.
 * Contains PMS credentials (apiToken) and optionally payment provider credentials
 * nested under service-specific keys (e.g. `authorizeNet`).
 *
 * `apiToken` is AES-256-GCM encrypted (iv:authTag:ciphertext hex) — never
 * stored or read as plaintext. `disabledAt` is not sensitive and stays
 * plain; only Cloudbeds sets it today (integration/appstate_changed).
 *
 * The `remotelock_*` tokens are a separate credential from `apiToken`: they
 * authorize Daisy against the hotel's own RemoteLock account, independently of
 * whichever PMS `apiToken` belongs to. Both are AES-256-GCM encrypted. They are
 * seeded by hand after a hotel authorizes Daisy from the RemoteLock
 * marketplace — that callback has no way to identify the hotel, so it only logs
 * the token pair (see `RemoteLockOAuthService`).
 *
 * `integrationAccountId` is Calry-only: Calry routes a call to the right
 * upstream PMS connection by header, so the token alone does not identify
 * the hotel. Not a secret, so it stays plain.
 * `oauth_client_id` / `oauth_client_secret` hold per-hotel OAuth Application
 * credentials (e.g. Stayntouch `client_credentials` grant). Both AES-256-GCM
 * encrypted. Which provider they belong to is determined by `hotels.pms_provider`,
 * so the fields are provider-agnostic — reusable for any future OAuth PMS.
 */
export interface ExternalAuthConfig {
  apiToken?: string;
  disabledAt?: string | null;
  authorizeNet?: AuthorizeNetConfig;
  remotelock_access_token?: string;
  remotelock_refresh_token?: string;
  integrationAccountId?: string;
  /**
   * Opera-backed Calry hotels only. Calry's unified availability and quote
   * endpoints do not work for Opera/OHIP, so those two reads go straight to
   * Opera through Calry's passthrough — which needs the property's own OHIP
   * host and property code. Neither is a secret.
   */
  operaHost?: string;
  operaPropertyCode?: string;
  /**
   * Calry room type id → Opera room type code. Calry reports Opera *rooms*
   * as room types (`1000`, `1001`, …) while every Opera availability and
   * rate call is keyed by room type code (`ECO`, `DEL`), and no Calry field
   * carries the code. Without an entry here the code is inferred from the
   * room description, which is only reliable when descriptions are distinct.
   */
  operaRoomTypeMap?: Record<string, string>;
  /**
   * Cashier Opera posts payments as. Opera rejects a cashiering post without
   * one, and the cashier must be open for the property's business date.
   */
  operaCashierId?: number;
  /**
   * Opera payment method code used when the money was collected outside Opera
   * (Stripe or Shift4) and the folio is only being told about it. Must be a
   * non-card method, otherwise Opera tries to settle it through OPI a second
   * time. Read from `GET /lov/v1/listOfValues/hotels/{id}/paymentMethods`.
   */
  operaExternalPaymentMethodCode?: string;
  /**
   * Opera payment method code for a card Opera settles itself through OPI.
   * Falls back to the card type returned by token exchange.
   */
  operaCardPaymentMethodCode?: string;
  /** Folio window payments are posted to. Defaults to `1`. */
  operaFolioWindowNo?: string;
  /** Transaction code used for the reversal posting that records a refund. */
  /**
   * Codes stamped on a reservation Daisy creates on Opera. All property
   * configuration, so each is omitted from the payload when unset rather than
   * defaulted to a code that may not exist on the property.
   */
  operaMarketCode?: string;
  operaSourceCode?: string;
  operaGuaranteeCode?: string;
  /**
   * Cancellation reason code. Opera refuses a cancellation without one
   * (`OPERAWS-RSV11046`); `CXL` is Oracle's common default but the valid codes
   * are per-property.
   */
  operaCancellationReasonCode?: string;
  oauth_client_id?: string;
  oauth_client_secret?: string;
  /**
   * Stayntouch regional instance key (e.g. "us1", "us2", "eu1").
   * Resolves to Connect API + Auth URLs via `STAYNTOUCH_INSTANCES`.
   * When absent, falls back to `STAYNTOUCH_BASE_URL` / `STAYNTOUCH_AUTH_URL` env vars.
   */
  stayntouchInstance?: string;
  cloudbedsPaymentSdk?: CloudbedsPaymentSdkConfig;
}

export interface SisterProperty {
  /** Daisy `hotels.id` of the sister hotel. */
  hotel_id: string;
  /** Name the agent says, e.g. "The Haven Hotel". */
  name: string;
  distance_miles?: number;
  /** Guest-facing phone number for call transfer (may differ from the hotel's VAPI assistant_phone_number). */
  phone_number?: string;
  /** Website the agent gives the guest. Defaults to the sister hotel's `hotels.url`. */
  website?: string;
}

export interface CrossSellConfiguration {
  enabled: boolean;
  /** In the order the agent should offer them (nearest first). */
  sister_properties: SisterProperty[];
  /**
   * true: check every sister hotel at once, each with `timeout_ms`, and return
   * all of them. Missing or false: the original check, one sister hotel at a
   * time, stopping at the first with a room (what Giri was built on).
   */
  check_all_sister_properties?: boolean;
  /** Time limit for each sister hotel's PMS availability check, with `check_all_sister_properties` only. Default {@link DEFAULT_SISTER_PROPERTY_TIMEOUT_MS}. */
  timeout_ms?: number;
}

export const DEFAULT_SISTER_PROPERTY_TIMEOUT_MS = 8000;
export const MIN_SISTER_PROPERTY_TIMEOUT_MS = 1000;
export const MAX_SISTER_PROPERTY_TIMEOUT_MS = 15000;
export const MAX_SISTER_PROPERTIES = 10;

export { type AuthorizeNetConfig } from '../authorizeNet/types';
export { type CloudbedsPaymentSdkConfig } from '../cloudbeds/types';
