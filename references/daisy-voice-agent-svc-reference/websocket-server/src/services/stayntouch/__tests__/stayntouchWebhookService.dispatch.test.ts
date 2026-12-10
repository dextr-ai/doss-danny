import { StayntouchWebhookService } from '@/services/stayntouch/stayntouchWebhookService';
import { StayntouchEvent } from '@/types/stayntouch.types';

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

describe('StayntouchWebhookService – event dispatch', () => {
  const mockHotelService = {
    getHotelByBusinessId: jest.fn(),
  };

  const mockReservationSyncService = {
    findLocalReservation: jest.fn(),
    syncEditReservation: jest.fn(),
  };

  const mockHotelConfigurationService = {
    getExternalAuthConfigByHotelId: jest.fn().mockResolvedValue(null),
  };

  const mockRoomReservationService = {
    findReservationByHotelPmsAndExternalIdentifiers: jest.fn(),
    cancelReservation: jest.fn(),
  };

  let service: StayntouchWebhookService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new StayntouchWebhookService(
      mockHotelService as any,
      mockReservationSyncService as any,
      mockRoomReservationService as any,
      mockHotelConfigurationService as any,
    );
  });

  it('routes edit_reservation to the edit handler', async () => {
    mockHotelService.getHotelByBusinessId.mockResolvedValue(null);

    const result = await service.handleWebhookEvent(
      buildEvent({ event: 'edit_reservation' }),
    );

    expect(mockHotelService.getHotelByBusinessId).toHaveBeenCalledWith('1001');
    expect(result.message).toContain('No hotel registered');
  });

  it('routes noshow_reservation to the same edit handler as edit_reservation', async () => {
    mockHotelService.getHotelByBusinessId.mockResolvedValue(null);

    const result = await service.handleWebhookEvent(
      buildEvent({ event: 'noshow_reservation' }),
    );

    expect(mockHotelService.getHotelByBusinessId).toHaveBeenCalledWith('1001');
    expect(result.message).toContain('No hotel registered');
  });

  it('routes cancel_reservation to the cancellation handler, not the edit handler', async () => {
    mockHotelService.getHotelByBusinessId.mockResolvedValue({
      id: 'hotel-uuid-1',
    });
    mockRoomReservationService.findReservationByHotelPmsAndExternalIdentifiers.mockResolvedValue(
      null,
    );

    const result = await service.handleWebhookEvent(
      buildEvent({ event: 'cancel_reservation' }),
    );

    expect(
      mockRoomReservationService.findReservationByHotelPmsAndExternalIdentifiers,
    ).toHaveBeenCalled();
    expect(
      mockReservationSyncService.findLocalReservation,
    ).not.toHaveBeenCalled();
    expect(result).toEqual({
      success: true,
      message: 'No local reservation found, skipped',
      reservation_id: 'CONF-1',
    });
  });

  it('ignores an event type that is still commented out (create_reservation)', async () => {
    const result = await service.handleWebhookEvent(
      buildEvent({ event: 'create_reservation' as any }),
    );

    expect(mockHotelService.getHotelByBusinessId).not.toHaveBeenCalled();
    expect(result).toEqual({
      success: true,
      message: 'Event type create_reservation ignored',
    });
  });

  it('ignores an unrecognized event type without throwing', async () => {
    const result = await service.handleWebhookEvent(
      buildEvent({ event: 'totally_unknown_event' as any }),
    );

    expect(result).toEqual({
      success: true,
      message: 'Event type totally_unknown_event ignored',
    });
  });

  it('ignores an event with no data payload', async () => {
    const result = await service.handleWebhookEvent({
      id: 1,
      object: 'event',
      event: 'edit_reservation',
      created_at: '2026-10-11T00:00:00.000Z',
    } as any);

    expect(mockHotelService.getHotelByBusinessId).not.toHaveBeenCalled();
    expect(result).toEqual({
      success: true,
      message:
        'StayNTouch webhook event ignored because data payload is missing',
    });
  });
});
