import {
  AVS_DECLINED,
  CARD_DECLINED,
  PaymentDeclineCode,
} from '../../errors/PaymentDeclinedError';
import {
  Shift4ResponseCode,
  Shift4SaleTransactionResult,
} from '../../types/shift4';

// Shift4 host reason 77 = "AVS value <x> not accepted." (merchant AVS rule).
const AVS_HOST_REASON_CODES = new Set(['77']);

const isNo = (v: unknown) => v === 'N' || v === false;
const isYes = (v: unknown) => v === 'Y' || v === true;

/**
 * Decides whether a non-approved Shift4 sale was rejected by address
 * verification (AVS) or is an ordinary card decline.
 *
 * Shift4 reports an AVS decline in different shapes:
 * - prod: hostResponse { reasonCode: '77', reasonDescription: 'AVS value N not accepted.' }
 * - sandbox: no hostResponse, authorizationCode 'AVS(N)' and/or avs.valid 'N'
 * - responseCode 'f' when POSHANDLEAVSFAIL is sent (Two-Pass)
 */
export function classifyShift4Decline(
  result: Shift4SaleTransactionResult | undefined,
): PaymentDeclineCode {
  const tx = result?.transaction;
  const host = tx?.hostResponse;

  // 'f' = AVS or CSC failure. Only AVS if AVS itself did not pass.
  if (tx?.responseCode === Shift4ResponseCode.AVS_CSC_FAILURE) {
    return isYes(tx.avs?.valid) ? CARD_DECLINED : AVS_DECLINED;
  }
  if (host?.reasonCode && AVS_HOST_REASON_CODES.has(String(host.reasonCode))) {
    return AVS_DECLINED;
  }
  if (/\bAVS\b/i.test(host?.reasonDescription ?? '')) {
    return AVS_DECLINED;
  }
  if (/^AVS\(/i.test(tx?.authorizationCode ?? '')) {
    return AVS_DECLINED;
  }
  // A host reason that isn't AVS (e.g. 05 Do not honor) is the real cause,
  // even if the AVS result also failed.
  if (host?.reasonCode || host?.reasonDescription) {
    return CARD_DECLINED;
  }
  if (isNo(tx?.avs?.valid)) {
    return AVS_DECLINED;
  }
  return CARD_DECLINED;
}

/**
 * One-line internal description of a decline for alerts and logs, e.g.
 * "D / AVS N / 77: AVS value N not accepted." Contains no card data.
 */
export function describeShift4Decline(
  result: Shift4SaleTransactionResult | undefined,
): string {
  const tx = result?.transaction;
  const parts = [tx?.responseCode || '?'];
  if (tx?.avs?.result) parts.push(`AVS ${tx.avs.result}`);
  const host = tx?.hostResponse;
  if (host?.reasonCode || host?.reasonDescription) {
    parts.push(
      [host.reasonCode, host.reasonDescription].filter(Boolean).join(': '),
    );
  }
  return parts.join(' / ');
}
