jest.mock('@/database/connection', () => ({
  __esModule: true,
  default: { transaction: jest.fn() },
}));

import db from '@/database/connection';
import { ReservationStatus } from '@/dtos/enum/ReservationStatus';
import { Hotel } from '@/models/Hotel';
import { Reservation } from '@/models/Reservation';
import { StayntouchReservationSyncService } from '@/services/stayntouch/StayntouchReservationSyncService';
import { GetReservationResponse } from '@/stayntouch/types/GetReservationResponse';
import { StayntouchEvent } from '@/types/stayntouch.types';

describe('StayntouchReservationSyncService.syncEditReservation – quote sync', () => {
  const trx = {
    commit: jest.fn(),
    rollback: jest.fn().mockResolvedValue(undefined),
  };
  const mockRoomReservationService = {
    updateReservationRecord: jest.fn(),
  };
  const mockQuoteService = {
    getQuoteByReservationId: jest.fn(),
    getQuoteByReservationIdForUpdate: jest.fn(),
    updateQuote: jest.fn(),
  };

  const hotel = {
    id: 'hotel-uuid-1',
    timezone: 'America/New_York',
  } as unknown as Hotel;

  // No customer_id, so the customer update is skipped and only the
  // reservation row and quote are touched.
  const localReservation = {
    id: 'res-uuid-1',
    booking_id: 'BK1',
    status: ReservationStatus.ACTIVE,
    check_in: new Date('2026-11-01'),
    check_out: new Date('2026-11-03'),
  } as unknown as Reservation;

  const event = { event: 'edit_reservation' } as unknown as StayntouchEvent;

  function buildReservation(
    status: string,
    nightlyAmount: number,
  ): GetReservationResponse {
    return {
      id: 31415926,
      hotel_id: 1001,
      confirmation_number: 'CONF-1',
      status,
      arrival_date: '2026-11-01',
      departure_date: '2026-11-03',
      updated_time: '2026-10-11T00:00:00.000Z',
      deposit_amount: 50,
      stay_dates: [
        { date: '2026-11-01', amount: nightlyAmount, exclusive_tax_amount: 0 },
        { date: '2026-11-02', amount: nightlyAmount, exclusive_tax_amount: 0 },
      ],
    } as unknown as GetReservationResponse;
  }

  const quote = {
    id: 'quote-uuid-1',
    base_rate: 200,
    taxes: 0,
    fees: 0,
    quote_object: { base_rate: 200, taxes: 0, total_amount: 200 },
  };

  let service: StayntouchReservationSyncService;

  beforeEach(() => {
    jest.clearAllMocks();
    (db.transaction as jest.Mock).mockResolvedValue(trx);
    mockQuoteService.getQuoteByReservationIdForUpdate.mockResolvedValue(quote);
    service = new StayntouchReservationSyncService(
      {} as any,
      {} as any,
      mockRoomReservationService as any,
      {} as any,
      mockQuoteService as any,
    );
  });

  function arrangeUpdatedStatus(status: ReservationStatus) {
    mockRoomReservationService.updateReservationRecord.mockResolvedValue({
      id: localReservation.id,
      status,
    });
  }

  it('reads the quote inside the transaction with a row lock, never unlocked', async () => {
    arrangeUpdatedStatus(ReservationStatus.ACTIVE);

    await service.syncEditReservation(
      buildReservation('RESERVED', 100),
      hotel,
      localReservation,
      event,
    );

    expect(
      mockQuoteService.getQuoteByReservationIdForUpdate,
    ).toHaveBeenCalledWith('res-uuid-1', trx);
    expect(mockQuoteService.getQuoteByReservationId).not.toHaveBeenCalled();
  });

  it('returns no price change and leaves the quote alone when the total is unchanged', async () => {
    arrangeUpdatedStatus(ReservationStatus.ACTIVE);

    const result = await service.syncEditReservation(
      buildReservation('RESERVED', 100),
      hotel,
      localReservation,
      event,
    );

    expect(result.priceChange).toBeNull();
    expect(mockQuoteService.updateQuote).not.toHaveBeenCalled();
    expect(trx.commit).toHaveBeenCalled();
  });

  it('updates the quote in the same transaction and reports the change when the total moved', async () => {
    arrangeUpdatedStatus(ReservationStatus.ACTIVE);

    const result = await service.syncEditReservation(
      buildReservation('RESERVED', 150),
      hotel,
      localReservation,
      event,
    );

    expect(mockQuoteService.updateQuote).toHaveBeenCalledWith(
      'quote-uuid-1',
      expect.objectContaining({ base_rate: 300, taxes: 0 }),
      trx,
    );
    expect(result.priceChange).toEqual(
      expect.objectContaining({
        oldTotal: 200,
        newTotal: 300,
        pmsPaidAmount: 50,
      }),
    );
  });

  it('returns the synced reservation status so the caller can skip closed stays', async () => {
    arrangeUpdatedStatus(ReservationStatus.NO_SHOW);

    const result = await service.syncEditReservation(
      buildReservation('NOSHOW', 150),
      hotel,
      localReservation,
      event,
    );

    expect(result.status).toBe(ReservationStatus.NO_SHOW);
  });
});
