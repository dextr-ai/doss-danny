// One phone normalisation used everywhere history is stored or looked up.

// Carrier placeholders for withheld caller ID (Twilio: Anonymous, Restricted, Blocked, Unknown, Unavailable).
// Every withheld caller arrives with the same one, so they must never key a caller history.
const PLACEHOLDERS = new Set(['266696687', '7378742833', '2562533', '8656696', '86282452253']);

/**
 * A stable key for a caller's number: E.164 digits without "+", assuming +1 for 10-digit numbers.
 * Null for anything that can't identify one person: withheld/placeholder IDs, short codes, junk.
 */
export function phoneKey(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  if (PLACEHOLDERS.has(digits)) return null;
  if (digits.length === 10) return `1${digits}`;
  if (digits.length < 11 || digits.length > 15) return null;
  return digits;
}
