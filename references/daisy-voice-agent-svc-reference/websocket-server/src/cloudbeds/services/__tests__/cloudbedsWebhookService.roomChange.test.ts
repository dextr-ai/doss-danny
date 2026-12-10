jest.mock('@/cloudbeds/services/cloudbedsCredentials', () => ({
  resolveCloudbedsCredentials: jest
    .fn()
    .mockResolvedValue({ apiToken: 'cbat_test_token', propertyID: '320454' }),
}));

import { CloudbedsWebhookService } from '@/cloudbeds/services/cloudbedsWebhookService';
import {
  CloudbedsAccommodationTypeChangedPayload,
  CloudbedsDatesChangedPayload,
} from '@/cloudbeds/types/WebhookPayload';
import { ReservationSource } from '@/dtos/enum/ReservationSource';
import { ReservationStatus } from '@/dtos/enum/ReservationStatus';
import { SessionType } from '@/dtos/enum/SessionType';
import { Hotel } from '@/models/Hotel';
import { Reservation } from '@/models/Reservation';
import { Country, PaymentProvider, PmsProvider } from '@/types/enums';

const MAIN_ID = '9891394002555';
const SUB_2 = '9891394002555-2';

function buildHotel(): Hotel {
  return {
    id: 'hotel-uuid-1',
    name: 'Test Hotel',
    business_id: '320454',
    pms_provider: PmsProvider.CLOUDBEDS,
    assistant_phone_number: '+15551234567',
    country: Country.US,
    timezone: 'America/New_York',
    telegram_check_in_group_id: 'group-1',
    telegram_alerts_group_id: 'group-2',
    sms_number: '+15551234567',
    internal_phone_number: '+15551234568',
    url: 'https://hotel.test',
    address: '1 Test St',
    image_url: 'https://hotel.test/image.png',
    currency: 'USD',
    payment_provider: PaymentProvider.CLOUDBEDS_SDK,
    created_at: new Date(),
    updated_at: new Date(),
  };
}

function buildRow(overrides: Partial<Reservation> = {}): Reservation {
  return {
    id: 'res-uuid-1',
    booking_id: 'BK1_1',
    business_id: '320454',
    hotel_id: 'hotel-uuid-1',
    pms_provider: PmsProvider.CLOUDBEDS,
    room_id: '683051',
    room_type: 'Queen',
    customer_id: 'cust-uuid-1',
    check_in: new Date('2026-11-12T00:00:00'),
    check_out: new Date('2026-11-15T00:00:00'),
    num_adults: 2,
    num_children: 0,
    phone_number: '+15551234567',
    status: ReservationStatus.ACTIVE,
    external_id: MAIN_ID,
    type: SessionType.CALL,
    source: ReservationSource.DIRECT_HOTEL_RESERVATION,
    created_at: new Date(),
    updated_at: new Date(),
    ...overrides,
  };
}

// Two rooms: room 1 unchanged (12–15), room 2 extended to the 17th.
function buildFullReservation(room2: Record<string, unknown> = {}) {
  return {
    reservationID: MAIN_ID,
    status: 'confirmed',
    balanceDetailed: { taxesFees: 60 },
    assigned: [
      {
        subReservationID: MAIN_ID,
        roomTypeID: '683051',
        roomTypeName: 'Queen',
        startDate: '2026-11-12',
        endDate: '2026-11-15',
        adults: '2',
        children: '0',
        roomTotal: '300',
        dailyRates: [{ date: '2026-11-12', rate: 100 }],
      },
      {
        subReservationID: SUB_2,
        roomTypeID: '683051',
        roomTypeName: 'Queen',
        startDate: '2026-11-12',
        endDate: '2026-11-17',
        adults: '2',
        children: '0',
        roomTotal: '500',
        dailyRates: [{ date: '2026-11-12', rate: 100 }],
        ...room2,
      },
    ],
    unassigned: [],
  };
}

function buildDatesChangedPayload(): CloudbedsDatesChangedPayload {
  return {
    version: '1.0',
    timestamp: 1793672012.261279,
    event: 'reservation/dates_changed',
    reservationId: MAIN_ID,
    propertyId: 320454,
    propertyId_str: '320454',
    startDate: '2026-11-12',
    endDate: '2026-11-17',
    subReservations: [
      {
        id: MAIN_ID,
        subReservationId: MAIN_ID,
        startDate: '2026-11-12',
        endDate: '2026-11-15',
      },
      {
        id: SUB_2,
        subReservationId: SUB_2,
        startDate: '2026-11-12',
        endDate: '2026-11-17',
      },
    ],
  };
}

function buildTypeChangedPayload(): CloudbedsAccommodationTypeChangedPayload {
  return {
    version: '1.0',
    timestamp: 1611758157.431234,
    event: 'reservation/accommodation_type_changed',
    reservationId: MAIN_ID,
    subReservationId: SUB_2,
    roomTypeId: 683055,
    propertyId: 320454,
    propertyId_str: '320454',
  };
}

describe('CloudbedsWebhookService – dates_changed / accommodation_type_changed', () => {
  const mockHotelService = { getHotelByBusinessId: jest.fn() };
  const mockSyncService = {
    findLocalReservation: jest.fn(),
    isDaisyOriginatedReservation: jest.fn(),
    syncRoomChange: jest.fn(),
    syncUpdateReservation: jest.fn(),
  };
  const mockClient = { getReservation: jest.fn() };

  const room1 = buildRow();
  const room2 = buildRow({
    id: 'res-uuid-2',
    booking_id: 'BK1_2',
    external_id: SUB_2,
  });

  let service: CloudbedsWebhookService;

  beforeEach(() => {
    jest.clearAllMocks();
    mockHotelService.getHotelByBusinessId.mockResolvedValue(buildHotel());
    mockSyncService.isDaisyOriginatedReservation.mockReturnValue(true);
    mockSyncService.findLocalReservation.mockImplementation(
      async (_hotel: Hotel, id: string) =>
        ({ [MAIN_ID]: room1, [SUB_2]: room2 })[id] ?? null,
    );
    mockSyncService.syncRoomChange.mockImplementation(
      async (_row: Reservation, patch: object) => ({
        updated: Object.keys(patch).length > 0,
      }),
    );
    mockClient.getReservation.mockResolvedValue(buildFullReservation());
    service = new CloudbedsWebhookService(
      mockHotelService as any,
      mockSyncService as any,
      mockClient as any,
      {} as any,
      {} as any,
    );
  });

  const callFor = (row: Reservation) =>
    mockSyncService.syncRoomChange.mock.calls.find(([r]) => r === row);

  describe('reservation/dates_changed', () => {
    it('updates only the room whose dates changed, found by its subReservationId', async () => {
      const result = await service.handleWebhookEvent(
        buildDatesChangedPayload(),
      );

      expect(mockClient.getReservation).toHaveBeenCalledTimes(1);
      expect(mockClient.getReservation).toHaveBeenCalledWith(
        { propertyID: '320454', reservationID: MAIN_ID },
        expect.anything(),
      );
      // Room 1: same dates → empty patch.
      expect(callFor(room1)?.[1]).toEqual({});
      // Room 2: only check_out moves; status/customer/phone never patched.
      expect(callFor(room2)?.[1]).toEqual({ check_out: '2026-11-17' });
      expect(result).toEqual({
        success: true,
        message: 'Updated 1 room(s) via reservation/dates_changed',
      });
    });

    it('works for a single-room booking (sub id = main id)', async () => {
      mockClient.getReservation.mockResolvedValue({
        ...buildFullReservation(),
        assigned: [
          { ...buildFullReservation().assigned[0], endDate: '2026-11-16' },
        ],
      });

      const result = await service.handleWebhookEvent({
        ...buildDatesChangedPayload(),
        subReservations: [
          { id: MAIN_ID, startDate: '2026-11-12', endDate: '2026-11-16' },
        ],
      } as CloudbedsDatesChangedPayload);

      expect(callFor(room1)?.[1]).toEqual({ check_out: '2026-11-16' });
      expect(result.message).toBe(
        'Updated 1 room(s) via reservation/dates_changed',
      );
    });

    it('falls back to the main reservationId when subReservations is missing', async () => {
      await service.handleWebhookEvent({
        ...buildDatesChangedPayload(),
        subReservations: undefined,
      } as CloudbedsDatesChangedPayload);

      expect(mockSyncService.findLocalReservation).toHaveBeenCalledWith(
        expect.anything(),
        MAIN_ID,
      );
      expect(mockClient.getReservation).toHaveBeenCalled();
    });

    it('skips without calling Cloudbeds for an unknown property', async () => {
      mockHotelService.getHotelByBusinessId.mockResolvedValue(null);

      const result = await service.handleWebhookEvent(
        buildDatesChangedPayload(),
      );

      expect(mockClient.getReservation).not.toHaveBeenCalled();
      expect(result).toEqual({
        success: true,
        message: 'Ignored: unknown property',
      });
    });

    it('skips without calling Cloudbeds when no room is a Dextr booking', async () => {
      mockSyncService.isDaisyOriginatedReservation.mockReturnValue(false);

      const result = await service.handleWebhookEvent(
        buildDatesChangedPayload(),
      );

      expect(mockClient.getReservation).not.toHaveBeenCalled();
      expect(mockSyncService.syncRoomChange).not.toHaveBeenCalled();
      expect(result.message).toBe('No ACTIVE Dextr reservation found, skipped');
    });

    it('skips without calling Cloudbeds when no room is found locally', async () => {
      mockSyncService.findLocalReservation.mockResolvedValue(null);

      const result = await service.handleWebhookEvent(
        buildDatesChangedPayload(),
      );

      expect(mockClient.getReservation).not.toHaveBeenCalled();
      expect(result.message).toBe('No ACTIVE Dextr reservation found, skipped');
    });

    it('does not sync rooms that are not ACTIVE', async () => {
      const cancelledRoom2 = { ...room2, status: ReservationStatus.CANCELLED };
      mockSyncService.findLocalReservation.mockImplementation(
        async (_hotel: Hotel, id: string) =>
          ({ [MAIN_ID]: room1, [SUB_2]: cancelledRoom2 })[id] ?? null,
      );

      await service.handleWebhookEvent(buildDatesChangedPayload());

      expect(mockSyncService.syncRoomChange).toHaveBeenCalledTimes(1);
      expect(mockSyncService.syncRoomChange.mock.calls[0][0]).toBe(room1);
    });

    it('skips when payload is missing required identifiers', async () => {
      const result = await service.handleWebhookEvent({
        ...buildDatesChangedPayload(),
        propertyId: undefined as any,
        propertyId_str: undefined,
      } as CloudbedsDatesChangedPayload);

      expect(mockHotelService.getHotelByBusinessId).not.toHaveBeenCalled();
      expect(result.message).toBe('Missing required identifiers');
    });
  });

  describe('reservation/accommodation_type_changed', () => {
    it("updates room 2's type and leaves room 1 alone", async () => {
      mockClient.getReservation.mockResolvedValue(
        buildFullReservation({
          roomTypeID: '683055',
          roomTypeName: 'King',
          endDate: '2026-11-15',
        }),
      );

      const result = await service.handleWebhookEvent(
        buildTypeChangedPayload(),
      );

      expect(mockSyncService.findLocalReservation).toHaveBeenCalledWith(
        expect.anything(),
        SUB_2,
      );
      expect(callFor(room2)?.[1]).toEqual({
        room_id: '683055',
        room_type: 'King',
      });
      expect(callFor(room1)?.[1]).toEqual({});
      expect(result.message).toBe(
        'Updated 1 room(s) via reservation/accommodation_type_changed',
      );
    });

    it('updates every room whose type changed, not only the one named in the payload', async () => {
      const full = buildFullReservation({
        roomTypeID: '683055',
        roomTypeName: 'King',
        endDate: '2026-11-15',
      });
      full.assigned[0] = {
        ...full.assigned[0],
        roomTypeID: '683060',
        roomTypeName: 'Suite',
      };
      mockClient.getReservation.mockResolvedValue(full);

      const result = await service.handleWebhookEvent(
        buildTypeChangedPayload(),
      );

      expect(callFor(room1)?.[1]).toEqual({
        room_id: '683060',
        room_type: 'Suite',
      });
      expect(callFor(room2)?.[1]).toEqual({
        room_id: '683055',
        room_type: 'King',
      });
      expect(result.message).toBe(
        'Updated 2 room(s) via reservation/accommodation_type_changed',
      );
    });

    it('also syncs a changed guest count', async () => {
      mockClient.getReservation.mockResolvedValue(
        buildFullReservation({
          endDate: '2026-11-15',
          adults: '3',
          children: '1',
        }),
      );

      await service.handleWebhookEvent(buildTypeChangedPayload());

      expect(callFor(room2)?.[1]).toEqual({ num_adults: 3, num_children: 1 });
    });
  });
});
