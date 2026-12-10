import { NoDataError } from '@/errors/NoDataError';
import { Hotel } from '@/models/Hotel';
import { RoomReservationService } from '../roomReservationService';

/**
 * reconcileStayntouchEditPayment only moves money (charge / auto-charge /
 * refund alert via _applyModificationBalanceAction) when StayNTouch's deposit
 * agrees with Dextr's own net payments. On a mismatch it alerts staff and
 * stops, so a lagging PMS deposit can never double-charge the guest.
 */
describe('RoomReservationService.reconcileStayntouchEditPayment', () => {
  const sendMessage = jest.fn();
  const hotel = {
    id: 'hotel-uuid-1',
    telegram_alerts_group_id: 'alerts-group',
    notification_type: 'telegram',
  } as unknown as Hotel;

  const baseParams = {
    localReservationId: 'res-uuid-1',
    hotel,
    originalCheckIn: new Date('2026-11-01'),
    originalCheckOut: new Date('2026-11-03'),
    newCheckIn: '2026-11-01',
    newCheckOut: '2026-11-04',
  };

  // Single room; new total from the synced quote is 300.
  const reservation = {
    id: 'res-uuid-1',
    booking_id: 'BK1',
    quote: { base_rate: 300, taxes: 0, fees: 0 },
  };

  let service: RoomReservationService;
  let applyBalance: jest.Mock;
  let getPaymentInfo: jest.Mock;
  let getReservations: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    applyBalance = jest.fn().mockResolvedValue(undefined);
    getPaymentInfo = jest.fn();
    getReservations = jest.fn().mockResolvedValue([reservation]);
    service = Object.assign(Object.create(RoomReservationService.prototype), {
      validateAndFetchReservationDetails: jest
        .fn()
        .mockResolvedValue({ booking_id: 'BK1' }),
      getReservationsByBookingId: getReservations,
      _getReservationPaymentInfo: getPaymentInfo,
      _applyModificationBalanceAction: applyBalance,
      hotelConfigurationService: {
        getHotelConfigurationByHotelId: jest.fn().mockResolvedValue(null),
      },
      notificationFactory: {
        getChatService: jest.fn().mockReturnValue({ sendMessage }),
      },
    });
  });

  it('alerts staff and does not charge when StayNTouch and Dextr paid amounts differ', async () => {
    // Dextr already collected 100; StayNTouch's deposit still shows 50.
    getPaymentInfo.mockResolvedValue({
      totalPaidAmount: 100,
      totalRefundedAmount: 0,
    });

    await service.reconcileStayntouchEditPayment({
      ...baseParams,
      pmsPaidAmount: 50,
    });

    expect(applyBalance).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    const { message } = sendMessage.mock.calls[0][0].content;
    expect(message).toContain('StayNTouch shows 50 paid, Dextr shows 100');
    expect(message).toContain('No charge, auto-charge or refund was made');
  });

  it('treats a missing StayNTouch deposit (0) against real Dextr payments as a mismatch', async () => {
    getPaymentInfo.mockResolvedValue({
      totalPaidAmount: 100,
      totalRefundedAmount: 0,
    });

    await service.reconcileStayntouchEditPayment({
      ...baseParams,
      pmsPaidAmount: 0,
    });

    expect(applyBalance).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it('applies the balance action when both sides agree', async () => {
    getPaymentInfo.mockResolvedValue({
      totalPaidAmount: 120,
      totalRefundedAmount: 20,
    });

    await service.reconcileStayntouchEditPayment({
      ...baseParams,
      pmsPaidAmount: 100,
    });

    expect(sendMessage).not.toHaveBeenCalled();
    expect(applyBalance).toHaveBeenCalledWith(
      expect.objectContaining({
        bookingId: 'BK1',
        totalReservationAmount: 300,
        remainingBalance: 200,
        netPaidAmount: 100,
        isPartialPaymentModel: true,
      }),
    );
  });

  it('treats no Dextr payments as 0, so a zero-deposit booking still proceeds', async () => {
    getPaymentInfo.mockRejectedValue(new NoDataError('no payments'));

    await service.reconcileStayntouchEditPayment({
      ...baseParams,
      pmsPaidAmount: 0,
    });

    expect(sendMessage).not.toHaveBeenCalled();
    expect(applyBalance).toHaveBeenCalledWith(
      expect.objectContaining({ remainingBalance: 300 }),
    );
  });

  it('skips multi-room bookings without touching payments', async () => {
    getReservations.mockResolvedValue([
      reservation,
      { ...reservation, id: 'res-uuid-2', booking_id: 'BK1_2' },
    ]);

    await service.reconcileStayntouchEditPayment({
      ...baseParams,
      pmsPaidAmount: 0,
    });

    expect(getPaymentInfo).not.toHaveBeenCalled();
    expect(applyBalance).not.toHaveBeenCalled();
  });
});
