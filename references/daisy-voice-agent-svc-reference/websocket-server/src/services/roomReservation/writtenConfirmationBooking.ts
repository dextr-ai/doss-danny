import { ReservationStatus } from '../../dtos/enum/ReservationStatus';
import { Reservation } from '../../dtos/Reservation';
import { WrittenConfirmationRefusedError } from '../../errors/WrittenConfirmationRefusedError';
import { isWrittenConfirmationRate } from '../../mews/utils/writtenConfirmationRate';
import {
  CreateMultiRoomReservationRequest,
  CreateRoomReservationRequest,
} from '../../models/request/roomReservation';
import { PMSQuote } from '../../pms/types/Quote';
import { RateCodeConfig } from '../../types/hotelConfiguration';
import { roundCurrency } from '../../utils/helper';
import { getReservationTotalAmount } from '../../utils/reservation';

/** A stay the email guest confirmed in writing, as the agent books it. */
export type WrittenConfirmationBookingRequest = (
  | { kind: 'single'; reservation: CreateRoomReservationRequest }
  | { kind: 'multi'; reservation: CreateMultiRoomReservationRequest }
) &
  WrittenConfirmation;

/** What the agent quoted the guest, checked again before booking. */
export interface WrittenConfirmation {
  /** The stay's total the guest confirmed, all rooms together. */
  quotedTotal: number;
}

/**
 * The refusal for booking these quotes without payment on the guest's written
 * confirmation, or null when they may be booked: every room must be on a rate
 * the hotel lists in `book_without_payment`, and the stay must still
 * cost what the guest was quoted.
 */
export function writtenConfirmationRefusal(
  rateCodeConfig: RateCodeConfig | null | undefined,
  quotes: PMSQuote[],
  confirmation: WrittenConfirmation,
): WrittenConfirmationRefusedError | null {
  const unlisted = quotes.find(
    (quote) =>
      !isWrittenConfirmationRate(rateCodeConfig, {
        id: quote.rate_id,
        shortName: quote.rate_short_name,
        name: quote.rate_name,
      }),
  );
  if (unlisted) {
    const rateName = unlisted.rate_name ?? unlisted.rate_code ?? 'this rate';
    return new WrittenConfirmationRefusedError(
      `The rate '${rateName}' can't be booked without payment. Create the booking with the payment link instead.`,
      'rate_not_listed',
    );
  }

  const total = roundCurrency(
    quotes.reduce((sum, quote) => sum + quote.total_amount, 0),
  );
  if (Math.round(total * 100) !== Math.round(confirmation.quotedTotal * 100)) {
    const currency = quotes[0]?.currency ?? '';
    return new WrittenConfirmationRefusedError(
      `The price has changed since the quote: the stay now costs ${total} ${currency}, not ${confirmation.quotedTotal}. Nothing was booked. Tell the guest the new price and book only once they confirm it.`,
      'price_changed',
    );
  }
  return null;
}

/** The room type of each room the request books, one entry per room. */
function requestedRoomIds(
  request: WrittenConfirmationBookingRequest,
): string[] {
  if (request.kind === 'single') return [String(request.reservation.room_id)];
  const { room_ids, people_per_room } = request.reservation;
  return [...new Set(room_ids)].flatMap((roomId) =>
    (people_per_room[roomId] ?? []).map(() => String(roomId)),
  );
}

const sameRoomIds = (a: string[], b: string[]) =>
  [...a].sort().join(',') === [...b].sort().join(',');

/**
 * The refusal for a confirmation when the thread already has a booking for the
 * stay (`existing`, its rooms not cancelled), or null when that booking is
 * this same request, booked, and is to be returned as already booked.
 */
export function existingBookingRefusal(
  existing: Reservation[],
  request: WrittenConfirmationBookingRequest,
): WrittenConfirmationRefusedError | null {
  const bookingId = parentBookingId(existing[0].booking_id);
  if (
    existing.some(
      (r) =>
        r.status === ReservationStatus.FAILED ||
        (r.status !== ReservationStatus.ACTIVE && r.external_id),
    )
  ) {
    return new WrittenConfirmationRefusedError(
      `Booking ${bookingId} for this stay may already be in Mews, but it could not be confirmed, and the hotel's staff are checking it. Nothing new was booked. Don't book this stay again; tell the guest the hotel will confirm their booking.`,
      'stay_unconfirmed',
    );
  }
  if (existing.some((r) => r.status !== ReservationStatus.ACTIVE)) {
    return new WrittenConfirmationRefusedError(
      `Booking ${bookingId} for this stay is being made right now. Nothing new was booked. Don't book this stay again.`,
      'stay_being_booked',
    );
  }

  const total = roundCurrency(
    existing.reduce((sum, r) => sum + getReservationTotalAmount(r), 0),
  );
  const sameRequest =
    sameRoomIds(
      existing.map((r) => String(r.room_id)),
      requestedRoomIds(request),
    ) && Math.round(total * 100) === Math.round(request.quotedTotal * 100);
  if (sameRequest) return null;
  return new WrittenConfirmationRefusedError(
    `This conversation already has booking ${bookingId} for these dates (${existing.length} room${existing.length > 1 ? 's' : ''}, total ${total}). This request is for different rooms or a different total, so nothing was booked. Ask the guest whether they want to change that booking instead.`,
    'different_booking_for_stay',
  );
}

/** What the agent gets back from a booking made on a written confirmation. */
export interface WrittenConfirmationResult {
  status: 'booked' | 'already_booked';
  booking_id: string;
  /** Mews reservation numbers, one per room. */
  confirmation_numbers: string[];
  check_in: Date;
  check_out: Date;
  rate: string | null;
  total_amount: number;
  currency: string | null;
  payment: string;
}

/** The note on each Mews reservation, so reception knows nothing was paid. */
export function writtenConfirmationNote(confirmedOn: string): string {
  return `Booked by Email AI on the guest's written confirmation of ${confirmedOn}. No payment taken.`;
}

/** The booking id shared by all rooms of a booking (multi-room ids end in `_<n>`). */
export function parentBookingId(bookingId: string): string {
  return bookingId.replace(/_\d+$/, '');
}

export function writtenConfirmationResult(
  status: WrittenConfirmationResult['status'],
  reservations: Reservation[],
): WrittenConfirmationResult {
  const [first] = reservations;
  const quoteObject = first.quote?.quote_object as PMSQuote | undefined;
  return {
    status,
    booking_id: parentBookingId(first.booking_id),
    confirmation_numbers: reservations
      .map((r) => r.external_public_id ?? r.external_id)
      .filter((n): n is string => Boolean(n)),
    check_in: first.check_in,
    check_out: first.check_out,
    rate: quoteObject?.rate_name ?? first.rate_code ?? null,
    total_amount: roundCurrency(
      reservations.reduce((sum, r) => sum + getReservationTotalAmount(r), 0),
    ),
    currency: quoteObject?.currency ?? null,
    payment:
      'No payment was taken. The guest pays at the hotel or through Mews online check-in.',
  };
}
