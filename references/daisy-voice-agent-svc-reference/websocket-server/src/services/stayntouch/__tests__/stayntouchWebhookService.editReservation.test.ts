process.env.STAYNTOUCH_BASE_URL = 'https://api.stayntouch.test/connect';

import { ReservationSource } from '@/dtos/enum/ReservationSource';
import { ReservationStatus } from '@/dtos/enum/ReservationStatus';
import { SessionType } from '@/dtos/enum/SessionType';
import { Hotel } from '@/models/Hotel';
import { Reservation } from '@/models/Reservation';
import { StayntouchWebhookService } from '@/services/stayntouch/stayntouchWebhookService';
import { StayntouchClient } from '@/stayntouch/client/StayntouchClient';
import { GetReservationResponse } from '@/stayntouch/types/GetReservationResponse';
import { Country, PaymentProvider } from '@/types/enums';
import { StayntouchEvent } from '@/types/stayntouch.types';

function buildHotel(overrides: Partial<Hotel> = {}): Hotel {
  return {
    id: 'hotel-uuid-1',
    name: 'Test Hotel',
    business_id: '1001',
    pms_provider: 'stayntouch',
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
    ...overrides,
  };
}

function buildEvent(overrides: Partial<StayntouchEvent> = {}): StayntouchEvent {
  return {
    id: 1,
    object: 'event',
    event: 'edit_reservation',
    created_at: '2026-10-11T00:00:00.000Z',
    data: {
      id: 31415926,
      hotel_id: '1001',
      confirmation_number: 'CONF-1',
      arrival_date: '2026-11-01',
      arrival_time: '15:00',
      departure_date: '2026-11-03',
      departure_time: '11:00',
      status: 'RESERVED',
    },
    ...overrides,
  };
}

function buildFullReservation(
  overrides: Partial<GetReservationResponse> = {},
): GetReservationResponse {
  return {
    id: 31415926,
    hotel_id: 1001,
    confirmation_number: 'CONF-1',
    currency_code: 'USD',
    status: 'RESERVED',
    arrival_date: '2026-11-05',
    arrival_time: '15:00',
    departure_date: '2026-11-07',
    departure_time: '11:00',
    booking_origin_code: '',
    booker_email: '',
    created_time: '2026-10-01T00:00:00.000Z',
    updated_time: '2026-10-11T00:00:00.000Z',
    deposit_amount: 0,
    market_segment_code: '',
    promotion_code: '',
    segment_code: '',
    source_code: '',
    purpose_of_stay_code: '',
    tax_exempt: false,
    upsell_applied: false,
    early_check_in_applied: false,
    late_check_out_applied: false,
    restrict_post: false,
    do_not_move: false,
    ...overrides,
  } as GetReservationResponse;
}

function buildLocalReservation(
  overrides: Partial<Reservation> = {},
): Reservation {
  return {
    id: 'res-uuid-1',
    booking_id: 'BK12345',
    business_id: '1001',
    hotel_id: 'hotel-uuid-1',
    pms_provider: 'stayntouch',
    room_id: 100,
    customer_id: 'cust-uuid-1',
    check_in: new Date('2026-11-01'),
    check_out: new Date('2026-11-03'),
    num_adults: 2,
    num_children: 0,
    phone_number: '+15551234567',
    status: ReservationStatus.ACTIVE,
    room_type: 'Deluxe King',
    external_id: '31415926',
    external_public_id: 'CONF-1',
    type: SessionType.CALL,
    source: ReservationSource.DIRECT_HOTEL_RESERVATION,
    created_at: new Date(),
    updated_at: new Date(),
    ...overrides,
  };
}

describe('StayntouchWebhookService – edit_reservation / noshow_reservation handling', () => {
  const mockHotelService = {
    getHotelByBusinessId: jest.fn(),
  };

  const mockReservationSyncService = {
    findLocalReservation: jest.fn(),
    syncEditReservation: jest.fn(),
  };

  const mockHotelConfigurationService = {
    getExternalAuthConfigByHotelId: jest.fn().mockResolvedValue(null),
    getHotelConfigurationByHotelId: jest.fn().mockResolvedValue(null),
  };

  const mockRoomReservationService = {
    findReservationByHotelPmsAndExternalIdentifiers: jest.fn(),
    cancelReservation: jest.fn(),
    reconcileStayntouchEditPayment: jest.fn(),
  };

  let getReservationSpy: jest.SpyInstance;
  let service: StayntouchWebhookService;

  beforeEach(() => {
    jest.clearAllMocks();
    getReservationSpy = jest.spyOn(
      StayntouchClient.prototype,
      'getReservation',
    );
    service = new StayntouchWebhookService(
      mockHotelService as any,
      mockReservationSyncService as any,
      mockRoomReservationService as any,
      mockHotelConfigurationService as any,
    );
  });

  afterEach(() => {
    getReservationSpy.mockRestore();
  });

  it('skips when no hotel is registered for the StayNTouch hotel_id', async () => {
    mockHotelService.getHotelByBusinessId.mockResolvedValue(null);

    const result = await service.handleWebhookEvent(buildEvent());

    expect(getReservationSpy).not.toHaveBeenCalled();
    expect(result.success).toBe(true);
    expect(result.message).toContain('No hotel registered');
  });

  it('skips when no local reservation is found (not yet synced via create_reservation)', async () => {
    const hotel = buildHotel();
    mockHotelService.getHotelByBusinessId.mockResolvedValue(hotel);
    getReservationSpy.mockResolvedValue(buildFullReservation());
    mockReservationSyncService.findLocalReservation.mockResolvedValue(null);

    const result = await service.handleWebhookEvent(buildEvent());

    expect(
      mockReservationSyncService.syncEditReservation,
    ).not.toHaveBeenCalled();
    expect(result).toEqual({
      success: true,
      message:
        'No local reservation to update; edit_reservation ignored until create_reservation is processed',
      reservation_id: '31415926',
    });
  });

  it('skips a local reservation that was not originated by Dextr', async () => {
    const hotel = buildHotel();
    const localReservation = buildLocalReservation({
      type: SessionType.EXTERNAL,
      source: ReservationSource.THIRD_PARTY_RESERVATION,
    });
    mockHotelService.getHotelByBusinessId.mockResolvedValue(hotel);
    getReservationSpy.mockResolvedValue(buildFullReservation());
    mockReservationSyncService.findLocalReservation.mockResolvedValue(
      localReservation,
    );

    const result = await service.handleWebhookEvent(buildEvent());

    expect(
      mockReservationSyncService.syncEditReservation,
    ).not.toHaveBeenCalled();
    expect(result).toEqual({
      success: true,
      message: 'Not a Dextr-originated reservation, skipped',
      reservation_id: '31415926',
    });
  });

  it('syncs a Dextr-originated reservation on edit_reservation', async () => {
    const hotel = buildHotel();
    const localReservation = buildLocalReservation();
    const fullReservation = buildFullReservation();
    mockHotelService.getHotelByBusinessId.mockResolvedValue(hotel);
    getReservationSpy.mockResolvedValue(fullReservation);
    mockReservationSyncService.findLocalReservation.mockResolvedValue(
      localReservation,
    );
    mockReservationSyncService.syncEditReservation.mockResolvedValue({
      reservationId: 'res-uuid-1',
      customerId: 'cust-uuid-1',
    });

    const event = buildEvent({ event: 'edit_reservation' });
    const result = await service.handleWebhookEvent(event);

    expect(mockReservationSyncService.syncEditReservation).toHaveBeenCalledWith(
      fullReservation,
      hotel,
      localReservation,
      event,
      undefined,
    );
    expect(result).toEqual({
      success: true,
      message: 'Reservation updated from StayNTouch',
      reservation_id: 'res-uuid-1',
    });
  });

  it('syncs a Dextr-originated reservation on noshow_reservation via the same handler', async () => {
    const hotel = buildHotel();
    const localReservation = buildLocalReservation({
      status: ReservationStatus.ACTIVE,
    });
    const fullReservation = buildFullReservation({ status: 'NOSHOW' });
    mockHotelService.getHotelByBusinessId.mockResolvedValue(hotel);
    getReservationSpy.mockResolvedValue(fullReservation);
    mockReservationSyncService.findLocalReservation.mockResolvedValue(
      localReservation,
    );
    mockReservationSyncService.syncEditReservation.mockResolvedValue({
      reservationId: 'res-uuid-1',
      customerId: 'cust-uuid-1',
    });

    const event = buildEvent({ event: 'noshow_reservation' as any });
    const result = await service.handleWebhookEvent(event);

    expect(mockReservationSyncService.syncEditReservation).toHaveBeenCalledWith(
      fullReservation,
      hotel,
      localReservation,
      event,
      undefined,
    );
    expect(result).toEqual({
      success: true,
      message: 'Reservation updated from StayNTouch',
      reservation_id: 'res-uuid-1',
    });
  });

  describe('payment reconciliation after a price change', () => {
    const priceChange = {
      oldTotal: 200,
      newTotal: 300,
      pmsPaidAmount: 48,
      originalCheckIn: new Date('2026-11-01'),
      originalCheckOut: new Date('2026-11-03'),
    };

    function arrange(
      hotel: Hotel,
      change: typeof priceChange | null,
      status: ReservationStatus = ReservationStatus.ACTIVE,
    ) {
      mockHotelService.getHotelByBusinessId.mockResolvedValue(hotel);
      getReservationSpy.mockResolvedValue(buildFullReservation());
      mockReservationSyncService.findLocalReservation.mockResolvedValue(
        buildLocalReservation(),
      );
      mockReservationSyncService.syncEditReservation.mockResolvedValue({
        reservationId: 'res-uuid-1',
        customerId: 'cust-uuid-1',
        status,
        priceChange: change,
      });
    }

    it.each([ReservationStatus.NO_SHOW, ReservationStatus.CANCELLED])(
      'does not reconcile a %s reservation even when the total changed',
      async (status) => {
        arrange(buildHotel(), priceChange, status);

        const result = await service.handleWebhookEvent(
          buildEvent({ event: 'noshow_reservation' as any }),
        );

        expect(
          mockRoomReservationService.reconcileStayntouchEditPayment,
        ).not.toHaveBeenCalled();
        expect(result).toEqual({
          success: true,
          message: 'Reservation updated from StayNTouch',
          reservation_id: 'res-uuid-1',
        });
      },
    );

    it('reconciles payments for a Shift4 hotel when the total changed', async () => {
      const hotel = buildHotel();
      arrange(hotel, priceChange);

      const result = await service.handleWebhookEvent(buildEvent());

      expect(
        mockRoomReservationService.reconcileStayntouchEditPayment,
      ).toHaveBeenCalledWith({
        localReservationId: 'res-uuid-1',
        hotel,
        pmsPaidAmount: 48,
        originalCheckIn: priceChange.originalCheckIn,
        originalCheckOut: priceChange.originalCheckOut,
        newCheckIn: '2026-11-05',
        newCheckOut: '2026-11-07',
      });
      expect(result.success).toBe(true);
    });

    it('does not reconcile when the total is unchanged', async () => {
      arrange(buildHotel(), null);

      await service.handleWebhookEvent(buildEvent());

      expect(
        mockRoomReservationService.reconcileStayntouchEditPayment,
      ).not.toHaveBeenCalled();
    });

    it('does not reconcile for hotels that are not on Shift4', async () => {
      arrange(
        buildHotel({ payment_provider: PaymentProvider.STRIPE }),
        priceChange,
      );

      await service.handleWebhookEvent(buildEvent());

      expect(
        mockRoomReservationService.reconcileStayntouchEditPayment,
      ).not.toHaveBeenCalled();
    });

    it('still reports success when reconciliation throws, since the sync already committed', async () => {
      arrange(buildHotel(), priceChange);
      mockRoomReservationService.reconcileStayntouchEditPayment.mockRejectedValue(
        new Error('charge failed'),
      );

      const result = await service.handleWebhookEvent(buildEvent());

      expect(result).toEqual({
        success: true,
        message: 'Reservation updated from StayNTouch',
        reservation_id: 'res-uuid-1',
      });
    });
  });

  it('returns a graceful error response if the sync throws, instead of crashing', async () => {
    const hotel = buildHotel();
    const localReservation = buildLocalReservation();
    mockHotelService.getHotelByBusinessId.mockResolvedValue(hotel);
    getReservationSpy.mockResolvedValue(buildFullReservation());
    mockReservationSyncService.findLocalReservation.mockResolvedValue(
      localReservation,
    );
    mockReservationSyncService.syncEditReservation.mockRejectedValue(
      new Error('db exploded'),
    );

    const result = await service.handleWebhookEvent(buildEvent());

    expect(result.success).toBe(false);
    expect(result.message).toContain('db exploded');
  });

  it('multi-room: edits to one room never touch its sibling room sharing the same confirmation number', async () => {
    const hotel = buildHotel();

    const roomAFull = buildFullReservation({ id: 1001 });
    const roomBFull = buildFullReservation({ id: 1002 });
    const roomALocal = buildLocalReservation({
      id: 'res-uuid-room-a',
      external_id: '1001',
      booking_id: 'BK12345_1',
    });
    const roomBLocal = buildLocalReservation({
      id: 'res-uuid-room-b',
      external_id: '1002',
      booking_id: 'BK12345_2',
    });

    mockHotelService.getHotelByBusinessId.mockResolvedValue(hotel);
    getReservationSpy.mockImplementation(async (externalId: string) => {
      return externalId === '1001' ? roomAFull : roomBFull;
    });
    mockReservationSyncService.findLocalReservation.mockImplementation(
      async (_hotel: Hotel, fullReservation: GetReservationResponse) => {
        return fullReservation.id === 1001 ? roomALocal : roomBLocal;
      },
    );
    mockReservationSyncService.syncEditReservation.mockImplementation(
      async (fullReservation: GetReservationResponse) => ({
        reservationId:
          fullReservation.id === 1001 ? 'res-uuid-room-a' : 'res-uuid-room-b',
        customerId: 'cust-uuid-1',
      }),
    );

    const roomAEvent = buildEvent({
      data: {
        ...buildEvent().data,
        id: 1001,
      },
    });
    const roomBEvent = buildEvent({
      data: {
        ...buildEvent().data,
        id: 1002,
      },
    });

    const roomAResult = await service.handleWebhookEvent(roomAEvent);
    const roomBResult = await service.handleWebhookEvent(roomBEvent);

    // Each event's sync call must be paired with its own room's local
    // reservation, never the sibling's — this is the multi-room risk called
    // out during planning (see project_stayntouch_update_sync memory).
    expect(
      mockReservationSyncService.syncEditReservation,
    ).toHaveBeenNthCalledWith(
      1,
      roomAFull,
      hotel,
      roomALocal,
      roomAEvent,
      undefined,
    );
    expect(
      mockReservationSyncService.syncEditReservation,
    ).toHaveBeenNthCalledWith(
      2,
      roomBFull,
      hotel,
      roomBLocal,
      roomBEvent,
      undefined,
    );
    expect(roomAResult.reservation_id).toBe('res-uuid-room-a');
    expect(roomBResult.reservation_id).toBe('res-uuid-room-b');
  });
});
