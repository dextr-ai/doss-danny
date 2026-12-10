/**
 * Where a door-code check's one-time code, or the door code itself after a
 * passed check, is sent: always a contact on the guest's reservation, never
 * one the caller gives.
 */
export enum GuestCodeChannel {
  /** The mobile number on the reservation. */
  SMS = 'sms',
  /** The email address on the reservation (`door_lock_config.email_enabled`). */
  EMAIL = 'email',
}
