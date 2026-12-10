import { Customer } from '@/dtos/Customer';
import { Quote } from '@/dtos/Quote';
import { Reservation } from '@/dtos/Reservation';
import { HostawayListing } from '@/hostaway/types/Listing';
import { HostawayReservationResult } from '@/hostaway/types/Reservation';
import {
  mapHostawayReservationToResponse,
  mapListingToRoom,
  mapReservationToHostawayRequest,
} from '@/hostaway/utils/mapper';

// Hostaway IDs can exceed Number.MAX_SAFE_INTEGER; Number() would round this to ...8100.
const LARGE_ID = '957144035275968076';

describe('Hostaway mapper: string IDs', () => {
  describe('mapHostawayReservationToResponse', () => {
    const baseResult = {
      channelReservationId: LARGE_ID,
      guestAuthHash: 'hash',
      guestPortalUrl: 'https://portal.test',
    } as unknown as HostawayReservationResult;

    it('keeps a large string hostawayReservationId exact', () => {
      const response = mapHostawayReservationToResponse({
        ...baseResult,
        id: LARGE_ID,
        hostawayReservationId: LARGE_ID,
      });

      expect(response.reservation_id).toBe(LARGE_ID);
      expect(response.channelReservationId).toBe(LARGE_ID);
    });

    it('falls back to a large string id when hostawayReservationId is empty', () => {
      const response = mapHostawayReservationToResponse({
        ...baseResult,
        id: LARGE_ID,
        hostawayReservationId: '',
      });

      expect(response.reservation_id).toBe(LARGE_ID);
    });

    it('converts a legacy numeric id to a string', () => {
      const response = mapHostawayReservationToResponse({
        ...baseResult,
        id: 123456,
        hostawayReservationId: 123456,
      });

      expect(response.reservation_id).toBe('123456');
    });
  });

  describe('mapListingToRoom', () => {
    it('keeps a large string listing id exact', () => {
      const room = mapListingToRoom({
        id: LARGE_ID,
        name: 'Ocean View',
        listingAmenities: [],
      } as unknown as HostawayListing);

      expect(room.room_id).toBe(LARGE_ID);
    });
  });

  describe('mapReservationToHostawayRequest', () => {
    it('sends a large room_id as the exact listingMapId string', () => {
      const request = mapReservationToHostawayRequest(
        {
          room_id: LARGE_ID,
          check_in: new Date('2026-12-01T00:00:00'),
          check_out: new Date('2026-12-03T00:00:00'),
          num_adults: 2,
        } as unknown as Reservation,
        {
          first_name: 'Ann',
          last_name: 'Lee',
          email: 'ann@example.com',
          phone_number: '+15555550100',
          address: { postal_code: '94105', state_or_province: 'CA' },
        } as unknown as Customer,
        { amount_charged: 200 } as unknown as Quote,
        2000,
      );

      expect(request.listingMapId).toBe(LARGE_ID);
    });
  });
});
