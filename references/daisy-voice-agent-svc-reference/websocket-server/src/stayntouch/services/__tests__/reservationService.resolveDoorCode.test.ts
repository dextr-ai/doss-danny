process.env.STAYNTOUCH_BASE_URL = 'https://api.stayntouch.test/connect';

const mockGetExternalReferences = jest.fn();

jest.mock('@/stayntouch/client/StayntouchClient', () => ({
  StayntouchClient: jest.fn(() => ({
    getReservationExternalReferences: mockGetExternalReferences,
  })),
}));

import { Hotel } from '@/models/Hotel';
import { StayntouchReservationService } from '@/stayntouch/services/reservationService';

const stay = {
  customer: { first_name: 'Ann', last_name: 'Smith' } as never,
  check_in: new Date('2026-08-01T19:00:00Z'),
  check_out: new Date('2026-08-05T15:00:00Z'),
};

const ref = (type: string, value: string, primary = true) => ({
  type,
  value,
  description: type,
  interface: null,
  primary,
});

describe('StayntouchReservationService door codes', () => {
  const hotel = {
    id: 'hotel-1',
    business_id: '547',
    timezone: 'America/New_York',
  } as unknown as Hotel;
  let service: StayntouchReservationService;

  beforeEach(() => {
    mockGetExternalReferences.mockReset();
    service = new StayntouchReservationService(
      'hotel-1',
      {} as never,
      {} as never,
    );
  });

  describe('resolveDoorCode', () => {
    it('returns the numeric ROOM_PIN', async () => {
      mockGetExternalReferences.mockResolvedValue({
        external_references: [
          ref('VERIFIED_STATUS', 'https://example.test'),
          ref('ROOM_PIN', ' 1111 '),
        ],
      });

      await expect(service.resolveDoorCode(hotel, '10')).resolves.toBe('1111');
      expect(mockGetExternalReferences).toHaveBeenCalledWith('10', 547);
    });

    it.each([
      ['no ROOM_PIN entry', [ref('VERIFIED_STATUS', 'x')]],
      ['empty references', []],
      ['non-numeric pin', [ref('ROOM_PIN', '12ab')]],
      ['blank pin', [ref('ROOM_PIN', '  ')]],
    ])('returns null for %s', async (_label, external_references) => {
      mockGetExternalReferences.mockResolvedValue({ external_references });

      await expect(service.resolveDoorCode(hotel, '10')).resolves.toBeNull();
    });

    it('returns null when the API call fails', async () => {
      mockGetExternalReferences.mockRejectedValue(new Error('500'));

      await expect(service.resolveDoorCode(hotel, '10')).resolves.toBeNull();
    });
  });

  describe('resolveDoorCodes', () => {
    it('uses external_id and skips external_public_id once a code is found', async () => {
      mockGetExternalReferences.mockResolvedValue({
        external_references: [ref('ROOM_PIN', '1234')],
      });

      const result = await service.resolveDoorCodes(hotel, [
        {
          booking_id: 'BK1',
          external_id: '111',
          external_public_id: '222',
          ...stay,
        },
      ]);

      expect(result).toEqual([
        {
          booking_id: 'BK1',
          pin: '1234',
          guest_name: 'Ann Smith',
          starts_at: '2026-08-01T15:00:00',
          ends_at: '2026-08-05T11:00:00',
        },
      ]);
      expect(mockGetExternalReferences).toHaveBeenCalledTimes(1);
      expect(mockGetExternalReferences).toHaveBeenCalledWith('111', 547);
    });

    it('falls back to external_public_id when external_id has no code', async () => {
      mockGetExternalReferences
        .mockResolvedValueOnce({ external_references: [] })
        .mockResolvedValueOnce({
          external_references: [ref('ROOM_PIN', '5678')],
        });

      const result = await service.resolveDoorCodes(hotel, [
        {
          booking_id: 'BK1',
          external_id: '111',
          external_public_id: '222',
          ...stay,
        },
      ]);

      expect(result).toEqual([
        {
          booking_id: 'BK1',
          pin: '5678',
          guest_name: 'Ann Smith',
          starts_at: '2026-08-01T15:00:00',
          ends_at: '2026-08-05T11:00:00',
        },
      ]);
      expect(mockGetExternalReferences).toHaveBeenLastCalledWith('222', 547);
    });

    it('omits reservations that have no code', async () => {
      mockGetExternalReferences.mockResolvedValue({ external_references: [] });

      await expect(
        service.resolveDoorCodes(hotel, [
          { booking_id: 'BK1', external_id: '111', ...stay },
          { booking_id: 'BK2', ...stay },
        ]),
      ).resolves.toEqual([]);
    });
  });
});
