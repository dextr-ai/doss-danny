import { ReservationSource } from '../../../dtos/enum/ReservationSource';
import { SourceCodeCancellationRules } from '../../../types/hotelConfiguration';
import {
  mapStayntouchSourceCodeToReservationSource,
  resolveReservationSource,
} from '../helper';

describe('resolveReservationSource', () => {
  const stoneyCreekRules: SourceCodeCancellationRules = {
    block_ota: ['OTA', 'GDS'],
    transfer_to_desk: ['Rooming List'],
  };

  describe('with per-hotel rules (Stoney Creek)', () => {
    it('blocks OTA as THIRD_PARTY_RESERVATION', () => {
      expect(resolveReservationSource('OTA', stoneyCreekRules)).toBe(
        ReservationSource.THIRD_PARTY_RESERVATION,
      );
    });

    it('blocks GDS as THIRD_PARTY_RESERVATION', () => {
      expect(resolveReservationSource('GDS', stoneyCreekRules)).toBe(
        ReservationSource.THIRD_PARTY_RESERVATION,
      );
    });

    it('blocks Rooming List as FRONT_DESK_MANAGED_RESERVATION', () => {
      expect(resolveReservationSource('Rooming List', stoneyCreekRules)).toBe(
        ReservationSource.FRONT_DESK_MANAGED_RESERVATION,
      );
    });

    it.each([
      'AI Voice',
      'Call Center',
      'Direct Call',
      'House',
      'Walk-In',
      'Website',
    ])('allows "%s" as DIRECT_HOTEL_RESERVATION', (code) => {
      expect(resolveReservationSource(code, stoneyCreekRules)).toBe(
        ReservationSource.DIRECT_HOTEL_RESERVATION,
      );
    });

    it('matches case-insensitively', () => {
      expect(resolveReservationSource('ota', stoneyCreekRules)).toBe(
        ReservationSource.THIRD_PARTY_RESERVATION,
      );
      expect(resolveReservationSource('rooming list', stoneyCreekRules)).toBe(
        ReservationSource.FRONT_DESK_MANAGED_RESERVATION,
      );
      expect(resolveReservationSource('ROOMING LIST', stoneyCreekRules)).toBe(
        ReservationSource.FRONT_DESK_MANAGED_RESERVATION,
      );
    });

    it('allows unknown source codes as DIRECT_HOTEL_RESERVATION', () => {
      expect(resolveReservationSource('SomethingNew', stoneyCreekRules)).toBe(
        ReservationSource.DIRECT_HOTEL_RESERVATION,
      );
    });

    it('handles undefined source code as DIRECT (not in rules)', () => {
      expect(resolveReservationSource(undefined, stoneyCreekRules)).toBe(
        ReservationSource.DIRECT_HOTEL_RESERVATION,
      );
    });

    it('handles empty string as DIRECT (not in rules)', () => {
      expect(resolveReservationSource('', stoneyCreekRules)).toBe(
        ReservationSource.DIRECT_HOTEL_RESERVATION,
      );
    });
  });

  describe('with only block_ota rules', () => {
    const otaOnlyRules: SourceCodeCancellationRules = {
      block_ota: ['OTA'],
    };

    it('blocks OTA', () => {
      expect(resolveReservationSource('OTA', otaOnlyRules)).toBe(
        ReservationSource.THIRD_PARTY_RESERVATION,
      );
    });

    it('allows everything else', () => {
      expect(resolveReservationSource('Walk-In', otaOnlyRules)).toBe(
        ReservationSource.DIRECT_HOTEL_RESERVATION,
      );
    });
  });

  describe('with only transfer_to_desk rules', () => {
    const deskOnlyRules: SourceCodeCancellationRules = {
      transfer_to_desk: ['Group'],
    };

    it('transfers Group', () => {
      expect(resolveReservationSource('Group', deskOnlyRules)).toBe(
        ReservationSource.FRONT_DESK_MANAGED_RESERVATION,
      );
    });

    it('allows everything else', () => {
      expect(resolveReservationSource('OTA', deskOnlyRules)).toBe(
        ReservationSource.DIRECT_HOTEL_RESERVATION,
      );
    });
  });

  describe('legacy fallback (no rules — Giri behaviour)', () => {
    it.each([null, undefined])(
      'falls back to legacy when rules is %p',
      (rules) => {
        expect(resolveReservationSource('Property', rules as any)).toBe(
          ReservationSource.DIRECT_HOTEL_RESERVATION,
        );
        expect(resolveReservationSource('Hotel Website', rules as any)).toBe(
          ReservationSource.DIRECT_HOTEL_RESERVATION,
        );
        expect(resolveReservationSource('OTA', rules as any)).toBe(
          ReservationSource.THIRD_PARTY_RESERVATION,
        );
        expect(resolveReservationSource('GDS', rules as any)).toBe(
          ReservationSource.THIRD_PARTY_RESERVATION,
        );
      },
    );

    it('falls back to legacy when rules has empty arrays', () => {
      const emptyRules: SourceCodeCancellationRules = {
        block_ota: [],
        transfer_to_desk: [],
      };
      expect(resolveReservationSource('Property', emptyRules)).toBe(
        ReservationSource.DIRECT_HOTEL_RESERVATION,
      );
      expect(resolveReservationSource('OTA', emptyRules)).toBe(
        ReservationSource.THIRD_PARTY_RESERVATION,
      );
    });

    it('treats unknown codes as THIRD_PARTY in legacy mode', () => {
      expect(resolveReservationSource('Walk-In', null)).toBe(
        ReservationSource.THIRD_PARTY_RESERVATION,
      );
    });
  });
});

describe('mapStayntouchSourceCodeToReservationSource (legacy)', () => {
  it('maps "property" to DIRECT', () => {
    expect(mapStayntouchSourceCodeToReservationSource('property')).toBe(
      ReservationSource.DIRECT_HOTEL_RESERVATION,
    );
    expect(mapStayntouchSourceCodeToReservationSource('Property')).toBe(
      ReservationSource.DIRECT_HOTEL_RESERVATION,
    );
  });

  it('maps "hotel website" to DIRECT', () => {
    expect(mapStayntouchSourceCodeToReservationSource('Hotel Website')).toBe(
      ReservationSource.DIRECT_HOTEL_RESERVATION,
    );
  });

  it('maps everything else to THIRD_PARTY', () => {
    expect(mapStayntouchSourceCodeToReservationSource('OTA')).toBe(
      ReservationSource.THIRD_PARTY_RESERVATION,
    );
    expect(mapStayntouchSourceCodeToReservationSource('GDS')).toBe(
      ReservationSource.THIRD_PARTY_RESERVATION,
    );
    expect(mapStayntouchSourceCodeToReservationSource(undefined)).toBe(
      ReservationSource.THIRD_PARTY_RESERVATION,
    );
  });
});
