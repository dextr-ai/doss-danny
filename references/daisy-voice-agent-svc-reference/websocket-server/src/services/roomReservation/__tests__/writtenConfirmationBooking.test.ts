/* global describe, expect, it */
import { ReservationStatus } from '@/dtos/enum/ReservationStatus';
import { SessionType } from '@/dtos/enum/SessionType';
import { Reservation } from '@/dtos/Reservation';
import { WrittenConfirmationRefusedError } from '@/errors/WrittenConfirmationRefusedError';
import { PMSQuote } from '@/pms/types/Quote';
import {
  existingBookingRefusal,
  parentBookingId,
  writtenConfirmationRefusal,
  writtenConfirmationResult,
} from '@/services/roomReservation/writtenConfirmationBooking';

const CONFIG = { book_without_payment: { rates: ['FF', 'FFiF'] } };

const quote = (overrides: Partial<PMSQuote> = {}): PMSQuote => ({
  base_rate: 180,
  taxes: 12.6,
  fees: 0,
  total_amount: 192.6,
  amountCharged: 192.6,
  currency: 'EUR',
  rate_id: 'rate-ff',
  rate_code: 'rate-ff',
  rate_short_name: 'FF',
  rate_name: 'Fully Flexible',
  ...overrides,
});

describe('writtenConfirmationRefusal', () => {
  it('allows a listed rate at the quoted total', () => {
    expect(
      writtenConfirmationRefusal(CONFIG, [quote()], { quotedTotal: 192.6 }),
    ).toBeNull();
  });

  it('allows several rooms on listed rates whose totals add up to the quote', () => {
    expect(
      writtenConfirmationRefusal(
        CONFIG,
        [quote(), quote({ rate_short_name: 'FFiF', total_amount: 216.4 })],
        { quotedTotal: 409 },
      ),
    ).toBeNull();
  });

  it('refuses when any room is on a rate the hotel does not list', () => {
    const refusal = writtenConfirmationRefusal(
      CONFIG,
      [
        quote(),
        quote({ rate_short_name: 'NE', rate_name: 'Nicht Erstattbar' }),
      ],
      { quotedTotal: 385.2 },
    );

    expect(refusal).toBeInstanceOf(WrittenConfirmationRefusedError);
    expect(refusal?.reason).toBe('rate_not_listed');
    expect(refusal?.message).toBe(
      "The rate 'Nicht Erstattbar' can't be booked without payment. Create the booking with the payment link instead.",
    );
  });

  it('refuses every rate at a hotel without book_without_payment', () => {
    expect(
      writtenConfirmationRefusal(null, [quote()], { quotedTotal: 192.6 })
        ?.reason,
    ).toBe('rate_not_listed');
  });

  it('refuses when the price changed since the quote', () => {
    const refusal = writtenConfirmationRefusal(
      CONFIG,
      [quote({ total_amount: 210 })],
      { quotedTotal: 192.6 },
    );

    expect(refusal?.reason).toBe('price_changed');
    expect(refusal?.message).toBe(
      'The price has changed since the quote: the stay now costs 210 EUR, not 192.6. Nothing was booked. Tell the guest the new price and book only once they confirm it.',
    );
  });

  it('refuses a one-cent difference', () => {
    expect(
      writtenConfirmationRefusal(CONFIG, [quote({ total_amount: 192.6 })], {
        quotedTotal: 192.59,
      })?.reason,
    ).toBe('price_changed');
  });

  it('ignores a difference below one cent', () => {
    expect(
      writtenConfirmationRefusal(CONFIG, [quote({ total_amount: 192.604 })], {
        quotedTotal: 192.6,
      }),
    ).toBeNull();
  });
});

describe('existingBookingRefusal', () => {
  const room = (overrides: Partial<Reservation> = {}) =>
    ({
      booking_id: 'BK1',
      room_id: '101',
      status: ReservationStatus.ACTIVE,
      external_id: 'mews-1',
      quote: { base_rate: 180, taxes: 12.6, fees: 0 },
      ...overrides,
    }) as Reservation;

  const single = (roomId: string | number = 101, quotedTotal = 192.6) => ({
    kind: 'single' as const,
    quotedTotal,
    reservation: {
      check_in: '2027-03-12',
      check_out: '2027-03-14',
      room_id: roomId,
      num_adults: 2,
      customer_first_name: 'Anna',
      customer_last_name: 'Schmidt',
      customer_phone_number: '',
      session_type: SessionType.EMAIL,
    },
  });

  it('returns nothing for the same booked request, so it is returned as already booked', () => {
    expect(existingBookingRefusal([room()], single())).toBeNull();
  });

  it('matches a multi-room request room by room, one room per occupant group', () => {
    const request = {
      kind: 'multi' as const,
      quotedTotal: 385.2,
      reservation: {
        ...single().reservation,
        room_ids: [101, 101],
        people_per_room: {
          101: [
            { num_adults: 2, num_children: 0 },
            { num_adults: 1, num_children: 0 },
          ],
        },
      },
    };
    expect(
      existingBookingRefusal(
        [room({ booking_id: 'BK1_1' }), room({ booking_id: 'BK1_2' })],
        request,
      ),
    ).toBeNull();
  });

  it.each([
    ['other rooms', single(102)],
    ['another total', single(101, 180)],
  ])('refuses a request for %s', (_label, request) => {
    expect(existingBookingRefusal([room()], request)?.reason).toBe(
      'different_booking_for_stay',
    );
  });

  it.each([
    ['held for staff', { status: ReservationStatus.FAILED }],
    [
      'booked in Mews but not marked active',
      { status: ReservationStatus.INACTIVE },
    ],
  ])('refuses while the booking is %s', (_label, overrides) => {
    expect(existingBookingRefusal([room(overrides)], single())?.reason).toBe(
      'stay_unconfirmed',
    );
  });

  it('refuses while the booking is being made', () => {
    expect(
      existingBookingRefusal(
        [room({ status: ReservationStatus.INACTIVE, external_id: undefined })],
        single(),
      )?.reason,
    ).toBe('stay_being_booked');
  });
});

describe('parentBookingId', () => {
  it.each([
    ['BK20640_2', 'BK20640'],
    ['BK20640', 'BK20640'],
  ])('%s belongs to booking %s', (bookingId, parent) => {
    expect(parentBookingId(bookingId)).toBe(parent);
  });
});

describe('writtenConfirmationResult', () => {
  it('sums the rooms and lists their Mews numbers', () => {
    const room = (bookingId: string, number: string, total: number) =>
      ({
        booking_id: bookingId,
        external_id: `mews-${number}`,
        external_public_id: number,
        check_in: new Date('2027-03-12'),
        check_out: new Date('2027-03-14'),
        quote: {
          base_rate: total - 10,
          taxes: 10,
          fees: 0,
          quote_object: quote({ total_amount: total }),
        },
      }) as unknown as Reservation;

    expect(
      writtenConfirmationResult('booked', [
        room('BK1_1', '3610', 192.6),
        room('BK1_2', '3611', 216.4),
      ]),
    ).toEqual({
      status: 'booked',
      booking_id: 'BK1',
      confirmation_numbers: ['3610', '3611'],
      check_in: new Date('2027-03-12'),
      check_out: new Date('2027-03-14'),
      rate: 'Fully Flexible',
      total_amount: 409,
      currency: 'EUR',
      payment:
        'No payment was taken. The guest pays at the hotel or through Mews online check-in.',
    });
  });
});
