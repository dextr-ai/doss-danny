const MASK = '•••';

/** Anything shaped like an email address, wherever it appears in a text. */
const EMAIL_IN_TEXT = /[^\s@<>"'(),;:]+@[^\s@<>"'(),;:]+\.[^\s@<>"'(),;:]+/g;

/**
 * An email address an agent can say without reading it out in full: the
 * first character of the name, then the whole domain (`l•••@laura2.com`).
 */
export function maskEmail(email: string): string {
  const address = email.trim();
  const at = address.lastIndexOf('@');
  if (at < 1) return MASK;
  return `${address[0]}${MASK}${address.slice(at)}`;
}

/** A phone number as its last 4 digits (`•••1234`). */
export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 4 ? `${MASK}${digits.slice(-4)}` : MASK;
}

/** The text with every email address in it masked ({@link maskEmail}), for logs and errors. */
export function maskEmailAddresses(text: string): string {
  return text.replace(EMAIL_IN_TEXT, (email) => maskEmail(email));
}

/** The text with every run of 4 or more digits masked (`[digits]`), for errors that can quote a phone number. */
export function maskDigits(text: string): string {
  return text.replace(/\d{4,}/g, '[digits]');
}

/** A name for logs: its first letter and how many letters it has (`A7`), never the name. */
export function maskName(name: string): string {
  const letters = (name ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}]/gu, '');
  return letters ? `${letters[0].toUpperCase()}${letters.length}` : '';
}
