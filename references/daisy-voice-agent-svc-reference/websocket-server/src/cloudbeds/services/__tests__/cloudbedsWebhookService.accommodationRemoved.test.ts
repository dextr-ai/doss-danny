import { CloudbedsWebhookService } from '@/cloudbeds/services/cloudbedsWebhookService';
import { CloudbedsAccommodationRemovedPayload } from '@/cloudbeds/types/WebhookPayload';
import { CancellationSource } from '@/dtos/enum/CancellationSource';
import { ReservationSource } from '@/dtos/enum/ReservationSource';
import { ReservationStatus } from '@/dtos/enum/ReservationStatus';
import { SessionType } from '@/dtos/enum/SessionType';
import { Hotel } from '@/models/Hotel';
import { Reservation } from '@/models/Reservation';
import { Country, PaymentProvider, PmsProvider } from '@/types/enums';

function buildHotel(): Hotel {
  return {
    id: 'hotel-uuid-1',
    name: 'Test Hotel',
    business_id: '12345',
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
    payment_provider: PaymentProvider.SHIFT4,
    created_at: new Date(),
    updated_at: new Date(),
  };
}

function buildAccommodationRemovedPayload(
  overrides: Partial<CloudbedsAccommodationRemovedPayload> = {},
): CloudbedsAccommodationRemovedPayload {
  return {
    version: '1.0',
    timestamp: 1793625880.058716,
    event: 'reservation/accommodation_removed',
    reservationId: '3305226534193',
    subReservationId: '3305226534193-3',
    propertyId: 12345,
    propertyId_str: '12345',
    roomTypeId: 683055,
    roomId: null,
    bookingRoomId: '245139951',
    ...overrides,
  };
}

// Default fixture represents a Dextr-originated reservation (created via a
// call/chat/sms/web session), matching the one flow this handler now serves.
function buildLocalReservation(
  overrides: Partial<Reservation> = {},
): Reservation {
  return {
    id: 'res-uuid-1',
    booking_id: 'BK12345_3',
    business_id: '12345',
    hotel_id: 'hotel-uuid-1',
    pms_provider: PmsProvider.CLOUDBEDS,
    room_id: 100,
    customer_id: 'cust-uuid-1',
    check_in: new Date('2026-07-05'),
    check_out: new Date('2026-07-08'),
    num_adults: 2,
    num_children: 0,
    phone_number: '+15551234567',
    status: ReservationStatus.ACTIVE,
    room_type: 'Deluxe King',
    external_id: '3305226534193-3',
    type: SessionType.CALL,
    source: ReservationSource.DIRECT_HOTEL_RESERVATION,
    created_at: new Date(),
    updated_at: new Date(),
    ...overrides,
  };
}

describe('CloudbedsWebhookService – reservation/accommodation_removed', () => {
  const mockHotelService = {
    getHotelByBusinessId: jest.fn(),
  };

  const mockSyncService = {
    findLocalReservation: jest.fn(),
    syncCreateReservation: jest.fn(),
    syncUpdateReservation: jest.fn(),
    isDaisyOriginatedReservation: jest.fn(),
  };

  const mockClient = {
    getReservation: jest.fn(),
  };

  const mockHotelConfigRepo = {
    setExternalAuthConfigDisabledAt: jest.fn(),
  };

  const mockRoomReservationService = {
    cancelReservation: jest.fn(),
  };

  let service: CloudbedsWebhookService;

  beforeEach(() => {
    jest.clearAllMocks();
    mockSyncService.isDaisyOriginatedReservation.mockReturnValue(true);
    service = new CloudbedsWebhookService(
      mockHotelService as any,
      mockSyncService as any,
      mockClient as any,
      mockHotelConfigRepo as any,
      mockRoomReservationService as any,
    );
  });

  it('cancels only the removed room, found by its subReservationId', async () => {
    const hotel = buildHotel();
    const localReservation = buildLocalReservation();

    mockHotelService.getHotelByBusinessId.mockResolvedValue(hotel);
    mockSyncService.findLocalReservation.mockResolvedValue(localReservation);
    mockRoomReservationService.cancelReservation.mockResolvedValue({
      reservationCancelResult: { id: 'res-uuid-1' },
      errors: [],
    });

    const result = await service.handleWebhookEvent(
      buildAccommodationRemovedPayload(),
    );

    expect(mockSyncService.findLocalReservation).toHaveBeenCalledWith(
      hotel,
      '3305226534193-3',
    );
    expect(mockClient.getReservation).not.toHaveBeenCalled();
    expect(mockRoomReservationService.cancelReservation).toHaveBeenCalledTimes(
      1,
    );
    expect(mockRoomReservationService.cancelReservation).toHaveBeenCalledWith(
      'BK12345_3',
      CancellationSource.PMS,
      undefined,
      'Room removed in Cloudbeds',
      hotel.id,
      { skipCancellationSms: false },
    );
    expect(result).toEqual({
      success: true,
      message: 'Room cancelled',
      reservation_id: 'res-uuid-1',
    });
  });

  it('prefers propertyId_str over the numeric propertyId', async () => {
    mockHotelService.getHotelByBusinessId.mockResolvedValue(null);

    await service.handleWebhookEvent(
      buildAccommodationRemovedPayload({
        propertyId: 9007199254740993,
        propertyId_str: '9007199254740993',
      }),
    );

    expect(mockHotelService.getHotelByBusinessId).toHaveBeenCalledWith(
      '9007199254740993',
    );
  });

  it('skips when subReservationId is missing', async () => {
    const result = await service.handleWebhookEvent(
      buildAccommodationRemovedPayload({ subReservationId: undefined as any }),
    );

    expect(mockHotelService.getHotelByBusinessId).not.toHaveBeenCalled();
    expect(mockRoomReservationService.cancelReservation).not.toHaveBeenCalled();
    expect(result).toEqual({
      success: true,
      message: 'Missing required identifiers',
    });
  });

  it('ignores unknown propertyId', async () => {
    mockHotelService.getHotelByBusinessId.mockResolvedValue(null);

    const result = await service.handleWebhookEvent(
      buildAccommodationRemovedPayload(),
    );

    expect(mockSyncService.findLocalReservation).not.toHaveBeenCalled();
    expect(result).toEqual({
      success: true,
      message: 'Ignored: unknown property',
    });
  });

  it('skips when no local room matches the subReservationId', async () => {
    mockHotelService.getHotelByBusinessId.mockResolvedValue(buildHotel());
    mockSyncService.findLocalReservation.mockResolvedValue(null);

    const result = await service.handleWebhookEvent(
      buildAccommodationRemovedPayload(),
    );

    expect(mockRoomReservationService.cancelReservation).not.toHaveBeenCalled();
    expect(result).toEqual({
      success: true,
      message: 'No local reservation found, skipped',
    });
  });

  it('skips when the reservation was not created via Dextr', async () => {
    mockHotelService.getHotelByBusinessId.mockResolvedValue(buildHotel());
    mockSyncService.findLocalReservation.mockResolvedValue(
      buildLocalReservation(),
    );
    mockSyncService.isDaisyOriginatedReservation.mockReturnValue(false);

    const result = await service.handleWebhookEvent(
      buildAccommodationRemovedPayload(),
    );

    expect(mockRoomReservationService.cancelReservation).not.toHaveBeenCalled();
    expect(result).toEqual({
      success: true,
      message: 'Not a Dextr-originated reservation, skipped',
    });
  });

  it('skips when the room is already CANCELLED (idempotent)', async () => {
    mockHotelService.getHotelByBusinessId.mockResolvedValue(buildHotel());
    mockSyncService.findLocalReservation.mockResolvedValue(
      buildLocalReservation({ status: ReservationStatus.CANCELLED }),
    );

    const result = await service.handleWebhookEvent(
      buildAccommodationRemovedPayload(),
    );

    expect(mockRoomReservationService.cancelReservation).not.toHaveBeenCalled();
    expect(result).toEqual({
      success: true,
      message: `Reservation already ${ReservationStatus.CANCELLED}, skipped`,
    });
  });

  it('skips when the room is not ACTIVE', async () => {
    mockHotelService.getHotelByBusinessId.mockResolvedValue(buildHotel());
    mockSyncService.findLocalReservation.mockResolvedValue(
      buildLocalReservation({ status: ReservationStatus.INACTIVE }),
    );

    const result = await service.handleWebhookEvent(
      buildAccommodationRemovedPayload(),
    );

    expect(mockRoomReservationService.cancelReservation).not.toHaveBeenCalled();
    expect(result).toEqual({
      success: true,
      message: `Reservation is ${ReservationStatus.INACTIVE}, not cancellable, skipped`,
    });
  });
});
