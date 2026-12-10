/**
 * Why a guest check by one-time code (`GuestVerificationService`) sent no
 * code or didn't accept one. Its own module so the stay rules per purpose
 * (`verificationPurpose.ts`) can use it without an import cycle.
 */
export enum GuestVerificationFailureReason {
  /**
   * The hotel isn't on Cloudbeds with `source_of_truth = daisy` and
   * `guest_verification = sms_code`, or the session isn't a call or a text
   * session the hotel lists in `door_lock_config.text_session_types`.
   */
  NOT_ENABLED = 'not_enabled',
  /** Daisy has no `ENCRYPTION_SECRET` to protect the codes with. */
  UNAVAILABLE = 'verification_unavailable',
  /** Cloudbeds has no such reservation for this property. */
  RESERVATION_NOT_FOUND = 'reservation_not_found',
  /** No guest on the reservation has the name the caller gave. */
  GUEST_NOT_ON_RESERVATION = 'guest_not_on_reservation',
  /** The reservation is cancelled, a no-show, not confirmed or checked out. */
  RESERVATION_NOT_ACTIVE = 'reservation_not_active',
  /** Today, in the hotel's timezone, is before check-in or after check-out. */
  NOT_IN_STAY_WINDOW = 'not_in_stay_window',
  /** `purpose: invoice`: the reservation's status isn't `checked_out`. */
  NOT_CHECKED_OUT = 'not_checked_out',
  /** `purpose: invoice`: the stay checked out more than `INVOICE_STAY_MAX_AGE_DAYS` days ago. */
  INVOICE_STAY_TOO_OLD = 'invoice_stay_too_old',
  /** Neither that guest nor the main guest has a mobile number the code can be texted to. */
  NO_MOBILE_ON_RESERVATION = 'no_mobile_on_reservation',
  /**
   * `channel: email`: neither that guest, the main guest nor the reservation
   * has an email address. `purpose: invoice`: the reservation has none to
   * send the invoice to.
   */
  NO_EMAIL_ON_RESERVATION = 'no_email_on_reservation',
  /**
   * `/send-door-code` with `send: parking_link`: the hotel has no
   * `door_lock_config.parking_registration_url` (it has no vehicle
   * registration), so nothing is sent.
   */
  NO_PARKING_LINK = 'no_parking_link',
  /** `channel: email`, but the hotel hasn't set `door_lock_config.email_enabled`. */
  CHANNEL_NOT_ENABLED = 'channel_not_enabled',
  /**
   * The request named where to send the code (an email address or phone
   * number). Codes only ever go to a contact on the reservation, so it is
   * refused before anything is read.
   */
  DESTINATION_NOT_ALLOWED = 'destination_not_allowed',
  /** Already `VERIFICATION_MAX_CODES_PER_HOUR` codes this hour for the reservation or on this call. */
  TOO_MANY_CODES = 'too_many_codes',
  /**
   * A check on this call, or for this reservation, ran out of tries
   * recently: the lock runs until `VERIFICATION_FAILED_LOCK_MINUTES` +
   * `VERIFICATION_CODE_VALID_MINUTES` minutes after that code was sent, so
   * at least an hour after the failure. The manager on duty takes over, so
   * no new code is sent.
   */
  VERIFICATION_FAILED = 'verification_failed',
  /** No SMS number or Twilio setup, or Twilio refused the text or didn't answer in time. */
  SMS_FAILED = 'sms_failed',
  /** SES refused the email or didn't answer in time. */
  EMAIL_FAILED = 'email_failed',
  /** Cloudbeds or Daisy's booking lookup failed or timed out. */
  RESERVATION_LOOKUP_FAILED = 'reservation_lookup_failed',
  /** No check with that id was started on this call. */
  VERIFICATION_NOT_FOUND = 'verification_not_found',
  /** The code is older than `VERIFICATION_CODE_VALID_MINUTES` minutes, or a newer code replaced it. */
  EXPIRED = 'expired',
  /** What was read back is the code of an earlier text on this call for this reservation. No try is used: ask for the newest text. */
  REPLACED_CODE = 'replaced_code',
  /**
   * What was read back is the code of a later text on this call whose send
   * failed (Twilio refused or timed out, yet it arrived). No try is used: ask
   * for the code in the earlier text, which still works.
   */
  WITHDRAWN_CODE = 'withdrawn_code',
  /** What was read back isn't 6 digits. No try is used: ask for all 6 digits again. */
  INCOMPLETE_CODE = 'incomplete_code',
  /** Not the code that was texted; `attempts_left` says how many tries remain. */
  WRONG_CODE = 'wrong_code',
  /** `VERIFICATION_MAX_ATTEMPTS` wrong codes: this check can't pass any more. */
  TOO_MANY_ATTEMPTS = 'too_many_attempts',
}
