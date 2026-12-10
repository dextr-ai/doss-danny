import { HotelService } from '../../hotel/hotelService';
import { RoomReservationService } from '../../roomReservation/roomReservationService';
import { SessionService } from '../SessionService';

const HOTEL_ID = '22222222-2222-4222-8222-222222222222';

function sessionLog(id: string, durationMs: number) {
  const started_at = new Date('2026-11-04T10:00:00Z');
  return {
    id,
    caller_phone_number: '+15551234567',
    created_at: started_at,
    updated_at: started_at,
    started_at,
    ended_at: new Date(started_at.getTime() + durationMs),
    cost: 0,
    intent: null,
    payment_status: 'none',
  };
}

describe('SessionService call duration rounding', () => {
  const getPaginatedSessionData = jest.fn();
  const getTotalCallLogCount = jest.fn();
  const getSessionsSummaryByHotelId = jest.fn();
  let service: SessionService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new SessionService({
      hotelService: {} as HotelService,
      roomReservationService: {
        getReservationsBySessionIds: jest.fn().mockResolvedValue([]),
      } as unknown as RoomReservationService,
    });
    Object.assign(service as unknown as Record<string, unknown>, {
      sessionRepository: {
        getPaginatedSessionData,
        getTotalCallLogCount,
        getSessionsSummaryByHotelId,
      },
    });
  });

  it('rounds each session up to whole minutes and keeps the raw seconds', async () => {
    getTotalCallLogCount.mockResolvedValue(4);
    getPaginatedSessionData.mockResolvedValue([
      sessionLog('s1', 45_000),
      sessionLog('s2', 75_000),
      sessionLog('s3', 60_000),
      sessionLog('s4', 0),
    ]);

    const result = await service.getCallLogList(
      { hotel_id: HOTEL_ID, page: 1, limit: 10 },
      { base_path: '/api/sessions?', query_params: {} },
    );

    expect(
      result.data.map((d) => [d.duration_seconds, d.raw_duration_seconds]),
    ).toEqual([
      [60, 45],
      [120, 75],
      [60, 60],
      [0, 0],
    ]);
  });

  it('returns the rounded and raw totals in the call summary', async () => {
    getSessionsSummaryByHotelId.mockResolvedValue({
      total_conversations: 2,
      total_duration: 180,
      total_raw_duration: 120,
    });

    const summary = await service.getCallSummary(HOTEL_ID);

    expect(summary).toEqual({
      calls: { total: 2, duration_seconds: 180, raw_duration_seconds: 120 },
    });
  });
});
