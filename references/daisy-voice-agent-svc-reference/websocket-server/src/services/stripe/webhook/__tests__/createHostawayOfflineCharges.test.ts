import { Reservation as ReservationDto } from '@/dtos/Reservation';
import hostawayClient from '@/hostaway/client/hostawayClient';
import { stripeWebhookService } from '@/services/stripe/webhook/stripeWebhookService';
import { PmsProvider } from '@/types/enums';

/**
 * Hostaway's guest-charges endpoint returns IDs as strings from Nov 23, 2026,
 * and new IDs exceed Number.MAX_SAFE_INTEGER. The reservation's external_id
 * must reach Hostaway unchanged: parseInt would round it to ...8100.
 */
describe('StripeWebhookService.createHostawayOfflineCharges (string IDs)', () => {
  const LARGE_ID = '957144035275968076';

  const createHostawayOfflineCharges = (
    reservations: ReservationDto[],
    amountCharged: number,
  ): Promise<void> =>
    (
      stripeWebhookService as unknown as {
        createHostawayOfflineCharges: (
          r: ReservationDto[],
          amount: number,
          currency: string,
        ) => Promise<void>;
      }
    ).createHostawayOfflineCharges(reservations, amountCharged, 'USD');

  const makeReservation = (externalId: string): ReservationDto =>
    ({
      id: 'res-1',
      booking_id: 'BK00001',
      external_id: externalId,
      pms_provider: PmsProvider.HOSTAWAY,
      quote: { amount_charged: 150 },
      hotel: { timezone: 'America/Los_Angeles' },
    }) as unknown as ReservationDto;

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('passes a large external_id to Hostaway exactly as stored', async () => {
    const createSpy = jest
      .spyOn(hostawayClient, 'createOfflineCharge')
      .mockResolvedValue({
        status: 'success',
        result: { id: LARGE_ID },
      } as Awaited<ReturnType<typeof hostawayClient.createOfflineCharge>>);

    await createHostawayOfflineCharges([makeReservation(LARGE_ID)], 150);

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(createSpy).toHaveBeenCalledWith(
      LARGE_ID,
      expect.objectContaining({ amount: 150, status: 'paid' }),
    );
  });
});
