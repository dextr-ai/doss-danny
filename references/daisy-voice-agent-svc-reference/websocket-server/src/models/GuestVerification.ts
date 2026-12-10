/** One text-code identity check (`POST /daisy/guest-verification/send`). */
export interface GuestVerification {
  id: string;
  hotel_id: string;
  /** The call the code was sent on. */
  session_id: string;
  /** The Cloudbeds reservation id. */
  reservation_id: string;
  /** What the check is for (`GuestVerificationPurpose`); `verify` checks never open a door code or invoice. */
  purpose: string;
  /** HMAC-SHA256 (hex) of the id and the code. */
  code_hash: string;
  /** Wrong codes read back so far. */
  attempts: number;
  expires_at: Date;
  verified_at: Date | null;
  created_at: Date;
}
