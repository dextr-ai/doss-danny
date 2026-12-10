import { BadRequestError } from '../../errors/BadRequestError';
import { NoDataError } from '../../errors/NoDataError';
import { MewsConfigurationError } from '../../mews/errors';
import { PaymentProvider } from '../../types/enums';
import { KpiStat, logKpi } from '../../utils/kpiLogger';

interface PaymentOutcomeContext {
  contextName: string;
  clientId?: string;
  contextId?: string;
}

/**
 * Logs the universal outcome of a card charge: `payment.success` or
 * `payment.failed`. Call it once per charge, right when the provider answers.
 */
export function logPaymentOutcome(
  succeeded: boolean,
  context: PaymentOutcomeContext,
): void {
  logKpi({
    stat: succeeded ? KpiStat.PaymentSuccess : KpiStat.PaymentFailed,
    value: 1,
    ...context,
  });
}

/**
 * Logs a charge call that threw as `payment.failed`, unless one of our own
 * checks (missing card, config or ids) stopped it before the provider was
 * called: no charge was attempted then.
 */
export function logPaymentError(
  error: unknown,
  context: PaymentOutcomeContext,
): void {
  if (
    error instanceof NoDataError ||
    error instanceof BadRequestError ||
    error instanceof MewsConfigurationError
  ) {
    return;
  }
  logPaymentOutcome(false, context);
}

/**
 * Whether a provider tells us the card result. Opera only reports that the
 * folio posting was accepted, so its charges stay out of the payment counts.
 */
export function reportsCardResult(provider: PaymentProvider): boolean {
  return provider !== PaymentProvider.OPERA;
}
