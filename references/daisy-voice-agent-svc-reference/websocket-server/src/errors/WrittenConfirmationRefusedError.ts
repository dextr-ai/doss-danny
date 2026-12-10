import { BadRequestError } from './BadRequestError';

/**
 * WrittenConfirmationRefusedError - A booking an email guest confirmed in
 * writing can't be made without payment: its rate isn't one the hotel books
 * that way, the price changed since the quote, or the thread already has a
 * different, pending or unconfirmed booking for the stay.
 * HTTP Status Code: 400 Bad Request
 */
export class WrittenConfirmationRefusedError extends BadRequestError {
  constructor(
    message: string,
    readonly reason:
      | 'rate_not_listed'
      | 'price_changed'
      | 'different_booking_for_stay'
      | 'stay_being_booked'
      | 'stay_unconfirmed',
  ) {
    super(message);
    Object.setPrototypeOf(this, WrittenConfirmationRefusedError.prototype);
  }
}
