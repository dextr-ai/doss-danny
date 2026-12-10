import { RateCodeConfig } from '../../types/hotelConfiguration';

/** The ways a Mews rate can be named in `book_without_payment.rates`. */
export interface RateIdentifiers {
  id?: string | number | null;
  shortName?: string | null;
  name?: string | null;
}

const normalize = (value: string) =>
  value.trim().replace(/\s+/g, ' ').toUpperCase();

/**
 * True when the hotel lets an email guest book this rate with no payment once
 * they confirm in writing (`rate_code_config.book_without_payment`).
 */
export function isWrittenConfirmationRate(
  rateCodeConfig: RateCodeConfig | null | undefined,
  rate: RateIdentifiers,
): boolean {
  const listed = rateCodeConfig?.book_without_payment?.rates;
  if (!listed?.length) return false;
  const wanted = new Set(listed.map(normalize));
  return [rate.shortName, rate.id, rate.name].some(
    (value) =>
      value != null &&
      String(value).trim() !== '' &&
      wanted.has(normalize(String(value))),
  );
}
