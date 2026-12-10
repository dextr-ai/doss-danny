import { CloudbedsTaxOrFee } from '../types';

/**
 * The amount of a Cloudbeds tax or fee for the night of `date` (YYYY-MM-DD):
 * the amount of the first `dateRanges` entry covering it, else `amount`.
 * A range is "start/end" (both ends included) or an open-ended "start".
 */
export function taxOrFeeAmountOn(
  taxOrFee: Pick<CloudbedsTaxOrFee, 'amount' | 'dateRanges'>,
  date: string,
): number {
  for (const { range, amount } of taxOrFee.dateRanges ?? []) {
    const [start, end] = String(range)
      .split('/')
      .map((part) => part.trim());
    const covers = Boolean(start) && date >= start && (!end || date <= end);
    const value = Number(amount);
    if (covers && Number.isFinite(value)) return value;
  }
  return parseFloat(String(taxOrFee.amount));
}
