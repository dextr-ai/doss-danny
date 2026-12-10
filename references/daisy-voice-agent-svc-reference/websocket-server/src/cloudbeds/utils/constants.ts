/**
 * Cloudbeds rounds totals its own way: an amount within this of Daisy's
 * figure counts as the same price, and a full payment may exceed Daisy's
 * quote by up to this so Cloudbeds' rounding still settles the folio.
 */
export const CLOUDBEDS_ROUNDING_TOLERANCE = 0.05;
