import {
  Reservation as ReservationDTO,
  ReservationWithPricingBreakdown,
} from '../dtos/Reservation';
import { PaymentProvider } from '../types/enums';
import { roundCurrency } from './helper';

/**
 * Payment providers whose PMS reservation does not carry our pet fee (pets
 * only reach it as partner-note text), so the hotel adds pets and collects
 * the fee itself.
 */
const PET_FEE_COLLECTED_AT_HOTEL_PROVIDERS: ReadonlySet<PaymentProvider> =
  new Set([PaymentProvider.RESNEXUS]);

/**
 * Returns the total reservation amount derived from the quote (base_rate + taxes + fees).
 * Shared by RoomReservationService, StripeWebhookService, and GuestCheckinSummaryService
 * so that total-amount logic lives in a single place.
 */
export function getReservationTotalAmount(
  reservation: ReservationWithPricingBreakdown,
): number {
  const quote = reservation.quote;
  return roundCurrency(
    (quote?.base_rate ?? 0) + (quote?.taxes ?? 0) + (quote?.fees ?? 0),
  );
}

/**
 * Returns the identifier that should be shared with the guest for a single
 * reservation. When a PMS exposes a human-friendly confirmation number via
 * `external_public_id` (e.g. Stayntouch), that is preferred; otherwise we fall
 * back to the internal PMS `external_id`.
 */
export function getGuestFacingReservationId(
  reservation: Pick<ReservationDTO, 'external_public_id' | 'external_id'>,
): string | undefined {
  return reservation.external_public_id || reservation.external_id || undefined;
}

/**
 * Returns the distinct guest-facing IDs for the supplied reservations. Falsy
 * values are dropped and duplicates are removed while preserving input order.
 */
export function getGuestFacingReservationIds(
  reservations: Array<
    Pick<ReservationDTO, 'external_public_id' | 'external_id'>
  >,
): string[] {
  const ids = reservations
    .map((r) => getGuestFacingReservationId(r))
    .filter((id): id is string => Boolean(id));
  return Array.from(new Set(ids));
}

export interface PetFeeToCollectAtHotel {
  /** Tax-inclusive pet fee summed over every room. */
  amount: number;
  /** Pets summed over every room. */
  numPets: number;
}

/**
 * Returns the tax-inclusive pet fee and the number of pets the hotel must add
 * and collect for these reservations, or null when the provider records the
 * fee itself or there is no pet fee.
 */
export function getPetFeeToCollectAtHotel(
  paymentProvider: PaymentProvider | null | undefined,
  reservations: Pick<ReservationDTO, 'quote' | 'num_pets'>[],
): PetFeeToCollectAtHotel | null {
  if (
    !paymentProvider ||
    !PET_FEE_COLLECTED_AT_HOTEL_PROVIDERS.has(paymentProvider)
  ) {
    return null;
  }
  const amount = roundCurrency(
    reservations.reduce(
      (acc, r) => acc + (r.quote?.platform_pricing?.pet_fee_incl_tax ?? 0),
      0,
    ),
  );
  if (amount <= 0) return null;
  const numPets = reservations.reduce((acc, r) => acc + (r.num_pets ?? 0), 0);
  return { amount, numPets };
}
