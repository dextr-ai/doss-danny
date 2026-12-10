import { BaseError } from './BaseError';

export const AVS_DECLINED = 'AVS_DECLINED';
export const CARD_DECLINED = 'CARD_DECLINED';

export type PaymentDeclineCode = typeof AVS_DECLINED | typeof CARD_DECLINED;

export const AVS_DECLINED_MESSAGE =
  'Address verification failed. Please check your billing address and ZIP code, or use a different card.';
export const CARD_DECLINED_MESSAGE =
  'Your card was declined. Please try again or use a different card.';

/**
 * HTTP Status Code: 402 Payment Required
 *
 * Thrown when the payment gateway declines a card. Provider-agnostic: the
 * message is guest-facing, and the frontend checks `errorCode` to decide it can
 * show it as-is. Never put raw gateway text or card data in the message.
 */
export class PaymentDeclinedError extends BaseError {
  errorCode: PaymentDeclineCode;
  paymentId?: string;
  invoiceId?: string;

  constructor(
    errorCode: PaymentDeclineCode,
    paymentId?: string,
    invoiceId?: string,
  ) {
    super(
      errorCode === AVS_DECLINED ? AVS_DECLINED_MESSAGE : CARD_DECLINED_MESSAGE,
    );
    this.name = 'PaymentDeclinedError';
    this.statusCode = 402;
    this.errorCode = errorCode;
    this.paymentId = paymentId;
    this.invoiceId = invoiceId;

    Object.setPrototypeOf(this, PaymentDeclinedError.prototype);
  }

  public toJSON() {
    return {
      message: this.message,
      statusCode: this.statusCode,
      errorCode: this.errorCode,
      paymentId: this.paymentId,
      invoiceId: this.invoiceId,
    };
  }
}
