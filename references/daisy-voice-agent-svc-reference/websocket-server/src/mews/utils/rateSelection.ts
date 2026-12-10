import { MewsRate } from '../types';

// Quotes persist rate_code as ExternalIdentifier ?? Id while availability
// reports ShortName, so a caller can hand back any of the three.
export function findRateByCode(
  rates: MewsRate[],
  code: string,
): MewsRate | undefined {
  const normalizedCode = code.toUpperCase();
  return rates.find(
    (r) =>
      r.ShortName?.toUpperCase() === normalizedCode ||
      r.ExternalIdentifier?.toUpperCase() === normalizedCode ||
      r.Id.toUpperCase() === normalizedCode,
  );
}

// The default public rate is the hotel's intended fallback; the first public
// rate in Mews's ordering can be a restricted one (e.g. non-refundable with a
// minimum advance).
export function pickFallbackRate(
  activeRates: MewsRate[],
): MewsRate | undefined {
  return (
    activeRates.find((r) => r.IsPublic && r.IsDefault) ??
    activeRates.find((r) => r.IsPublic) ??
    activeRates[0]
  );
}

export function selectQuoteRate(
  activeRates: MewsRate[],
  requestedRateCode?: string,
): MewsRate | undefined {
  const requested = requestedRateCode
    ? findRateByCode(activeRates, requestedRateCode)
    : undefined;
  return requested ?? pickFallbackRate(activeRates);
}
