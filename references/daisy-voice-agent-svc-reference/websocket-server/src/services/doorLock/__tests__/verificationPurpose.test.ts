/* global describe, expect, it */
import { CloudbedsGetReservationResponseData } from '@/cloudbeds/types';
import { GuestVerificationPurpose } from '@/dtos/enum/GuestVerificationPurpose';
import { HotelConfiguration } from '@/models/HotelConfiguration';
import {
  INVOICE_STAY_MAX_AGE_DAYS,
  invoiceRecipient,
  invoiceStayRefusal,
  parkingRegistrationUrl,
  stayRefusalFor,
  verifyStayRefusal,
} from '@/services/doorLock/verificationPurpose';
import { PARKING_REGISTRATION_URL_MAX } from '@/types/hotelConfiguration';

const TODAY = '2026-11-18';

/** Checked out yesterday, with the main guest's email on the reservation. */
function stay(
  overrides: Partial<CloudbedsGetReservationResponseData> = {},
): CloudbedsGetReservationResponseData {
  return {
    reservationID: '4156979090959',
    status: 'checked_out',
    startDate: '2026-11-14',
    endDate: '2026-11-17',
    guestEmail: 'ada.lovelace@laura2.com',
    ...overrides,
  };
}

describe('invoiceStayRefusal', () => {
  it('passes a stay that checked out recently', () => {
    expect(invoiceStayRefusal(stay(), TODAY)).toBeNull();
  });

  it(`passes a stay that checked out exactly ${INVOICE_STAY_MAX_AGE_DAYS} days ago`, () => {
    expect(
      invoiceStayRefusal(stay({ endDate: '2025-11-18' }), TODAY),
    ).toBeNull();
  });

  it(`refuses a stay that checked out more than ${INVOICE_STAY_MAX_AGE_DAYS} days ago`, () => {
    expect(invoiceStayRefusal(stay({ endDate: '2025-11-17' }), TODAY)).toBe(
      'invoice_stay_too_old',
    );
  });

  it('passes a guest who checked out before their booked check-out date', () => {
    expect(
      invoiceStayRefusal(stay({ endDate: '2026-11-20' }), TODAY),
    ).toBeNull();
  });

  it('refuses a stay without a check-out date', () => {
    expect(invoiceStayRefusal(stay({ endDate: undefined }), TODAY)).toBe(
      'invoice_stay_too_old',
    );
  });

  it.each([
    ['in house', 'checked_in'],
    ['still to come', 'confirmed'],
    ['not confirmed', 'not_confirmed'],
    ['cancelled', 'canceled'],
    ['a no-show', 'no_show'],
    ['without a status', undefined],
  ])('refuses a stay %s', (_case, status) => {
    expect(invoiceStayRefusal(stay({ status }), TODAY)).toBe('not_checked_out');
  });

  it('reads the status whatever its case', () => {
    expect(
      invoiceStayRefusal(stay({ status: ' Checked_Out ' }), TODAY),
    ).toBeNull();
  });
});

describe('invoiceRecipient', () => {
  it("is the reservation's own email, trimmed", () => {
    expect(
      invoiceRecipient(stay({ guestEmail: ' ada.lovelace@laura2.com ' })),
    ).toBe('ada.lovelace@laura2.com');
  });

  it("is never another guest's email on the reservation", () => {
    expect(
      invoiceRecipient(
        stay({
          guestEmail: '',
          guestList: {
            '900': {
              guestID: '900',
              guestEmail: 'grace.hopper@laura2.com',
              isMainGuest: false,
            },
          },
        }),
      ),
    ).toBeNull();
  });

  it.each(['', 'not-an-email', undefined])('is null for %p', (guestEmail) => {
    expect(invoiceRecipient(stay({ guestEmail }))).toBeNull();
  });
});

describe('verifyStayRefusal', () => {
  const upcoming = (
    overrides: Partial<CloudbedsGetReservationResponseData> = {},
  ) =>
    stay({
      status: 'confirmed',
      startDate: '2026-12-20',
      endDate: '2026-12-22',
      ...overrides,
    });

  it('passes an upcoming booking, one in house and one checking out today', () => {
    expect(verifyStayRefusal(upcoming(), TODAY)).toBeNull();
    expect(
      verifyStayRefusal(
        upcoming({ status: 'checked_in', startDate: '2026-11-15' }),
        TODAY,
      ),
    ).toBeNull();
    expect(verifyStayRefusal(upcoming({ endDate: TODAY }), TODAY)).toBeNull();
  });

  it('refuses a booking that checked out before today, or has no check-out date', () => {
    expect(verifyStayRefusal(upcoming({ endDate: '2026-11-17' }), TODAY)).toBe(
      'not_in_stay_window',
    );
    expect(verifyStayRefusal(upcoming({ endDate: undefined }), TODAY)).toBe(
      'not_in_stay_window',
    );
  });

  it.each(['checked_out', 'canceled', 'no_show', 'not_confirmed', undefined])(
    'refuses status %s',
    (status) => {
      expect(verifyStayRefusal(upcoming({ status }), TODAY)).toBe(
        'reservation_not_active',
      );
    },
  );

  it('is the rule stayRefusalFor applies to purpose verify, with no email needed', () => {
    expect(
      stayRefusalFor(
        GuestVerificationPurpose.VERIFY,
        upcoming({ guestEmail: '' }),
        TODAY,
      ),
    ).toBeNull();
  });
});

describe('stayRefusalFor', () => {
  it('invoice: a checked-out stay with an email passes', () => {
    expect(
      stayRefusalFor(GuestVerificationPurpose.INVOICE, stay(), TODAY),
    ).toBeNull();
  });

  it('invoice: refuses a checked-out stay without an email, so no code is sent for nothing', () => {
    expect(
      stayRefusalFor(
        GuestVerificationPurpose.INVOICE,
        stay({ guestEmail: '' }),
        TODAY,
      ),
    ).toBe('no_email_on_reservation');
  });

  it('invoice: refuses a stay in house', () => {
    expect(
      stayRefusalFor(
        GuestVerificationPurpose.INVOICE,
        stay({ status: 'checked_in', endDate: '2026-11-20' }),
        TODAY,
      ),
    ).toBe('not_checked_out');
  });

  it('door code: refuses a checked-out stay, as before', () => {
    expect(
      stayRefusalFor(GuestVerificationPurpose.DOOR_CODE, stay(), TODAY),
    ).toBe('reservation_not_active');
  });

  it('door code: refuses a stay that is not today, as before', () => {
    expect(
      stayRefusalFor(
        GuestVerificationPurpose.DOOR_CODE,
        stay({
          status: 'confirmed',
          startDate: '2026-12-01',
          endDate: '2026-12-03',
        }),
        TODAY,
      ),
    ).toBe('not_in_stay_window');
  });

  it('door code: passes a stay in house today, as before', () => {
    expect(
      stayRefusalFor(
        GuestVerificationPurpose.DOOR_CODE,
        stay({ status: 'checked_in', endDate: '2026-11-20' }),
        TODAY,
      ),
    ).toBeNull();
  });
});

describe('parkingRegistrationUrl', () => {
  const config = (url: unknown) =>
    ({
      door_lock_config: { parking_registration_url: url },
    }) as unknown as HotelConfiguration;
  const BASE = 'https://www.1850boone.com/guest-parking?x=';

  it('returns the trimmed https link', () => {
    expect(
      parkingRegistrationUrl(
        config('  https://www.1850boone.com/guest-parking '),
      ),
    ).toBe('https://www.1850boone.com/guest-parking');
  });

  it('accepts a link at the length limit and refuses one over it', () => {
    const atLimit =
      BASE + 'a'.repeat(PARKING_REGISTRATION_URL_MAX - BASE.length);
    expect(parkingRegistrationUrl(config(atLimit))).toBe(atLimit);
    expect(parkingRegistrationUrl(config(atLimit + 'a'))).toBeNull();
  });

  it('refuses anything that is not an https link', () => {
    for (const url of [
      'http://www.1850boone.com/guest-parking',
      'not a url',
      '',
      null,
      undefined,
      42,
    ]) {
      expect(parkingRegistrationUrl(config(url))).toBeNull();
    }
    expect(parkingRegistrationUrl(null)).toBeNull();
  });
});
