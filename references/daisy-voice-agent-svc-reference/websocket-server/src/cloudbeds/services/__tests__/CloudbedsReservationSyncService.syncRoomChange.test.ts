jest.mock('@/database/connection', () => ({
  __esModule: true,
  default: { transaction: jest.fn() },
}));

import { CloudbedsReservationSyncService } from '@/cloudbeds/services/CloudbedsReservationSyncService';
import db from '@/database/connection';
import { ReservationPaymentStatus } from '@/dtos/enum/ReservationPaymentStatus';
import { ReservationStatus } from '@/dtos/enum/ReservationStatus';
import { Reservation } from '@/models/Reservation';

describe('CloudbedsReservationSyncService.syncRoomChange', () => {
  const trx = {
    commit: jest.fn(),
    rollback: jest.fn().mockResolvedValue(undefined),
  };
  const mockRoomReservationService = {
    updateReservationRecord: jest.fn(),
    updateReservationPaymentStatus: jest.fn(),
  };

  const row = {
    id: 'res-uuid-2',
    booking_id: 'BK1_2',
    status: ReservationStatus.ACTIVE,
    payment_status: ReservationPaymentStatus.NOT_APPLICABLE,
  } as unknown as Reservation;

  let service: CloudbedsReservationSyncService;

  beforeEach(() => {
    jest.clearAllMocks();
    (db.transaction as jest.Mock).mockResolvedValue(trx);
    mockRoomReservationService.updateReservationRecord.mockResolvedValue({
      id: row.id,
    });
    service = new CloudbedsReservationSyncService(
      {} as any,
      {} as any,
      mockRoomReservationService as any,
    );
  });

  it.each([
    ReservationPaymentStatus.NOT_APPLICABLE,
    ReservationPaymentStatus.EXTERNALLY_MANAGED,
  ])(
    'writes the changed fields but leaves a %s room as is',
    async (paymentStatus) => {
      const room = { ...row, payment_status: paymentStatus } as Reservation;
      const result = await service.syncRoomChange(room, {
        check_out: '2026-11-17' as unknown as Date,
      });

      expect(
        mockRoomReservationService.updateReservationRecord,
      ).toHaveBeenCalledWith(row.id, { check_out: '2026-11-17' }, trx);
      expect(
        mockRoomReservationService.updateReservationPaymentStatus,
      ).not.toHaveBeenCalled();
      expect(trx.commit).toHaveBeenCalled();
      expect(result).toEqual({ updated: true, markedForReview: false });
    },
  );

  it.each([
    ReservationPaymentStatus.FULLY_PAID,
    ReservationPaymentStatus.PENDING,
  ])(
    'marks a %s room REVIEW_PENDING in the same transaction',
    async (paymentStatus) => {
      const result = await service.syncRoomChange(
        { ...row, payment_status: paymentStatus } as Reservation,
        { room_id: '683055' },
      );

      expect(
        mockRoomReservationService.updateReservationPaymentStatus,
      ).toHaveBeenCalledWith(
        [row.id],
        ReservationPaymentStatus.REVIEW_PENDING,
        trx,
      );
      expect(trx.commit).toHaveBeenCalled();
      expect(result).toEqual({ updated: true, markedForReview: true });
    },
  );

  it('writes nothing when no field changed', async () => {
    const result = await service.syncRoomChange(row, {});

    expect(db.transaction).not.toHaveBeenCalled();
    expect(
      mockRoomReservationService.updateReservationPaymentStatus,
    ).not.toHaveBeenCalled();
    expect(result).toEqual({ updated: false, markedForReview: false });
  });

  it('rolls back and rethrows when the payment-status update fails', async () => {
    mockRoomReservationService.updateReservationPaymentStatus.mockRejectedValue(
      new Error('db down'),
    );

    await expect(
      service.syncRoomChange(
        {
          ...row,
          payment_status: ReservationPaymentStatus.FULLY_PAID,
        } as Reservation,
        { check_out: '2026-11-17' as unknown as Date },
      ),
    ).rejects.toThrow('db down');
    expect(trx.rollback).toHaveBeenCalled();
    expect(trx.commit).not.toHaveBeenCalled();
  });

  it('rolls back when the row update returns nothing', async () => {
    mockRoomReservationService.updateReservationRecord.mockResolvedValue(null);

    await expect(
      service.syncRoomChange(row, {
        check_out: '2026-11-17' as unknown as Date,
      }),
    ).rejects.toThrow('Reservation update returned no row');
    expect(trx.rollback).toHaveBeenCalled();
  });
});
