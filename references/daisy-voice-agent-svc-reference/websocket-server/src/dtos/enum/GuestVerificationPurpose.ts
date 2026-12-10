/**
 * What a guest check by one-time code is for. It decides which stays may
 * have the check: a door code needs a live stay covering today, an invoice a
 * stay that has checked out, and verifying a caller for a booking one that
 * hasn't checked out yet.
 */
export enum GuestVerificationPurpose {
  /** The door code (`/reservation/door-code`, `/guest-verification/send-door-code`). */
  DOOR_CODE = 'door_code',
  /** The stay's invoice (`/guest-verification/send-invoice`). */
  INVOICE = 'invoice',
  /**
   * Only proves the caller can read a code texted to the booking's contact,
   * for a confirmed or in-house stay that has not checked out. A check passed
   * for this purpose never opens a door code or an invoice.
   */
  VERIFY = 'verify',
}
