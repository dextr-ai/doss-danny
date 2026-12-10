/* global describe, expect, it */
import { ReservationPaymentStatus } from '@/dtos/enum/ReservationPaymentStatus';
import { Reservation } from '@/dtos/Reservation';
import { NoDataError } from '@/errors/NoDataError';
import { PmsProvider } from '@/types/enums';
import { validateReservationForCreation } from '@/validators/reservationCreationSchema';

const booking = (
  pmsProvider: PmsProvider,
  paymentStatus?: ReservationPaymentStatus,
) =>
  ({
    booking_id: 'bk1001',
    hotel: { id: 'hotel-1', pms_provider: pmsProvider },
    quote: {},
    payment_status: paymentStatus,
    customer: {
      first_name: 'Anna',
      phone_number: '1a181de4abf562b1',
      email: 'anna@example.com',
      address: null,
    },
  }) as unknown as Reservation;

describe('validateReservationForCreation without an address', () => {
  it('accepts a Mews booking Dextr takes no payment for', () => {
    expect(() =>
      validateReservationForCreation(
        booking(PmsProvider.MEWS, ReservationPaymentStatus.NOT_APPLICABLE),
      ),
    ).not.toThrow();
  });

  it.each([
    ['a paid Mews booking', booking(PmsProvider.MEWS)],
    [
      'a no-payment booking at another PMS',
      booking(PmsProvider.CLOUDBEDS, ReservationPaymentStatus.NOT_APPLICABLE),
    ],
  ])('still refuses %s', (_label, reservation) => {
    expect(() => validateReservationForCreation(reservation)).toThrow(
      NoDataError,
    );
  });
});
