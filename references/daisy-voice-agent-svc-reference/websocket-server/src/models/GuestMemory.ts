/** How the guest reached the hotel in one remembered conversation. */
export type GuestMemoryChannel = 'CALL' | 'SMS' | 'CHAT' | 'EMAIL';

/** One remembered conversation. */
export interface GuestMemoryContact {
  /** When it ended (ISO 8601). */
  at: string;
  channel: GuestMemoryChannel;
  /** A short summary of what the guest wanted and what happened. */
  summary: string;
  /** The Daisy session it came from, so a repeated report replaces it instead of adding a copy. */
  session_id?: string;
}

/** What the agents remember about one guest at one hotel (`guest_memories`). */
export interface GuestMemory {
  id: string;
  hotel_id: string;
  /** Digits only, as `sessions.caller_phone_number` stores it. */
  phone_number: string;
  first_name: string | null;
  last_name: string | null;
  /** Latest first, at most `MAX_CONTACTS`. */
  contacts: GuestMemoryContact[];
  /** Every conversation since the memory began, including ones no longer kept in `contacts`. */
  contact_count: number;
  last_contact_at: Date;
  created_at: Date;
  updated_at: Date;
}
