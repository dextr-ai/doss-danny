import { SessionType } from '../../dtos/enum/SessionType';
import {
  validateMultiRoomReservationRequest,
  validateRoomReservationRequest,
} from '../validateReservationRequest';

const GUEST = {
  customer_first_name: 'Priya',
  customer_last_name: 'Shah',
  customer_phone_number: '+15559876543',
};

function single(sessionType: SessionType, customer: Record<string, unknown>) {
  return () =>
    validateRoomReservationRequest({
      check_in: '2099-01-07',
      check_out: '2099-01-09',
      num_adults: 2,
      room_id: 101,
      session_type: sessionType,
      ...customer,
    } as never);
}

function multi(sessionType: SessionType, customer: Record<string, unknown>) {
  return () =>
    validateMultiRoomReservationRequest({
      check_in: '2099-01-07',
      check_out: '2099-01-09',
      room_ids: [101, 102],
      people_per_room: {
        '101': [{ num_adults: 2 }],
        '102': [{ num_adults: 1 }],
      },
      session_type: sessionType,
      ...customer,
    } as never);
}

describe.each([
  ['single room', single],
  ['multi room', multi],
])('%s reservation customer details', (_label, build) => {
  describe('email', () => {
    it('needs no name and no phone number', () => {
      expect(build(SessionType.EMAIL, {})).not.toThrow();
    });

    it('treats empty strings as not given', () => {
      expect(
        build(SessionType.EMAIL, {
          customer_first_name: '',
          customer_last_name: '',
          customer_phone_number: '',
        }),
      ).not.toThrow();
    });

    it('accepts the details when the guest did give them', () => {
      expect(build(SessionType.EMAIL, GUEST)).not.toThrow();
    });
  });

  describe('call', () => {
    it('needs a phone number but no name', () => {
      expect(
        build(SessionType.CALL, { customer_phone_number: '+15559876543' }),
      ).not.toThrow();
      expect(build(SessionType.CALL, {})).toThrow(
        /Missing customer phone number/,
      );
    });

    it('still does not accept an empty name', () => {
      expect(
        build(SessionType.CALL, {
          customer_first_name: '',
          customer_phone_number: '+15559876543',
        }),
      ).toThrow();
    });
  });

  describe.each([SessionType.SMS, SessionType.CHAT])('%s', (sessionType) => {
    it.each([
      ['first name', { ...GUEST, customer_first_name: undefined }],
      ['last name', { ...GUEST, customer_last_name: undefined }],
      ['phone number', { ...GUEST, customer_phone_number: undefined }],
    ])('still needs the %s', (field, customer) => {
      expect(build(sessionType, customer)).toThrow(
        new RegExp(`Missing customer ${field}`),
      );
    });

    it('does not accept empty strings for them', () => {
      expect(
        build(sessionType, {
          customer_first_name: '',
          customer_last_name: '',
          customer_phone_number: '',
        }),
      ).toThrow();
    });

    it('accepts the details when all are given', () => {
      expect(build(sessionType, GUEST)).not.toThrow();
    });
  });
});
