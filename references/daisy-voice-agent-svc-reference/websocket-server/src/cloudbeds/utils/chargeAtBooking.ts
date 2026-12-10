import { roundCurrency } from '../../utils/helper';
import { KpiStat, logKpi } from '../../utils/kpiLogger';
import logger from '../../utils/logger';
import { CLOUDBEDS_ROUNDING_TOLERANCE } from './constants';

/**
 * A successful Cloudbeds charge at booking: what the card was charged, and
 * what the review page showed as due now for the same rooms.
 */
export interface CloudbedsChargeAtBooking {
  amountCharged: number;
  amountDueNow: number;
}

/** True when the charge differs from what the guest was shown by more than Cloudbeds' rounding. */
export function chargeDiffersFromDueNow(
  charge: CloudbedsChargeAtBooking,
): boolean {
  return (
    roundCurrency(Math.abs(charge.amountCharged - charge.amountDueNow)) >
    CLOUDBEDS_ROUNDING_TOLERANCE
  );
}

/** Logs and counts a charge that differs from what the guest was shown as due now. */
export function logChargeDiffersFromDueNow(
  charge: CloudbedsChargeAtBooking,
  bookingId: string,
  clientId: string,
  logPrefix: string,
): void {
  if (!chargeDiffersFromDueNow(charge)) return;
  logger.warn(
    `${logPrefix}: Cloudbeds charged ${charge.amountCharged} for ${bookingId}, but the review page showed ${charge.amountDueNow} due now; the Cloudbeds balance was lower than the quote`,
  );
  logKpi({
    stat: KpiStat.PaymentCloudbedsChargeDiffersFromQuote,
    value: 1,
    contextName: logPrefix,
    clientId,
    contextId: bookingId,
  });
}
