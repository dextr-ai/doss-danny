/* global beforeEach, describe, expect, it */
import { SessionType } from '../../dtos/enum/SessionType';
import {
  validateGetMultiRoomAvailabilityRequestParams,
  validateGetSingleRoomAvailabilityRequestParams,
  validateMultiRoomReservationRequest,
  validateRoomReservationRequest,
} from '../validateReservationRequest';

const STAY = { start_date: '2099-12-14', end_date: '2099-12-16' };
const GUEST = {
  check_in: '2099-12-14',
  check_out: '2099-12-16',
  customer_first_name: 'Priya',
  customer_last_name: 'Shah',
  customer_phone_number: '+15559876543',
  session_type: SessionType.CALL,
};

const validators: Array<[string, (promo: unknown) => { promo_code?: string }]> =
  [
    [
      'single-room availability',
      (promo_code) =>
        validateGetSingleRoomAvailabilityRequestParams({
          ...STAY,
          num_adults: 2,
          session_type: SessionType.CALL,
          promo_code,
        } as never),
    ],
    [
      'multi-room availability',
      (promo_code) =>
        validateGetMultiRoomAvailabilityRequestParams({
          ...STAY,
          promo_code,
        } as never),
    ],
    [
      'single-room reservation',
      (promo_code) =>
        validateRoomReservationRequest({
          ...GUEST,
          num_adults: 2,
          room_id: 101,
          promo_code,
        } as never),
    ],
    [
      'multi-room reservation',
      (promo_code) =>
        validateMultiRoomReservationRequest({
          ...GUEST,
          room_ids: [101],
          people_per_room: { '101': [{ num_adults: 2 }] },
          promo_code,
        } as never),
    ],
  ];

describe.each(validators)('promo_code on the %s request', (_name, validate) => {
  it('keeps it, trimmed', () => {
    expect(validate(' APP10 ').promo_code).toBe('APP10');
  });

  it('drops a blank or null code', () => {
    expect(validate('').promo_code).toBeUndefined();
    expect(validate(null).promo_code).toBeUndefined();
  });

  it('is optional', () => {
    expect(validate(undefined).promo_code).toBeUndefined();
  });

  it.each([[5], [{ code: 'APP10' }], [true], [['APP10']]])(
    'drops a code that is not a string (%j) instead of refusing the request',
    (promo) => {
      expect(validate(promo).promo_code).toBeUndefined();
    },
  );
});
