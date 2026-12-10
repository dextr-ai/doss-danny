import { PaymentStatus } from '@/dtos/enum/PaymentStatus';
import { ReservationStatus } from '@/dtos/enum/ReservationStatus';
import { SessionType } from '@/dtos/enum/SessionType';
import { installPgMemTestContextWithoutHotel } from '@/test/db/createPgMemTestContext';
import { seedStaleReservationWithPayment } from '@/test/fixtures/staleReservationFixture';
import { createTestRoomReservationService } from '@/test/stubs/createTestRoomReservationService';
import { RoomReservationService } from '../roomReservationService';

describe('RoomReservationService.cancelStaleReservationsAndPayments', () => {
  const ctx = installPgMemTestContextWithoutHotel();
  let service: RoomReservationService;

  beforeEach(() => {
    ({ service } = createTestRoomReservationService({ knex: ctx.knex }));
  });

  it('cancels stale inactive reservations and their pending payments', async () => {
    const fixture = await seedStaleReservationWithPayment(ctx.knex, {
      ageMinutes: 120,
    });

    const result = await service.cancelStaleReservationsAndPayments(60);

    expect(result).toEqual({
      cancelled: 1,
      errors: [],
      processed: 1,
      reservations_updated: 1,
    });

    const updatedReservation = await ctx
      .knex('reservations')
      .where({ id: fixture.reservationId })
      .first();
    const updatedPayment = await ctx
      .knex('payments')
      .where({ id: fixture.paymentId })
      .first();

    expect(updatedReservation.status).toBe(ReservationStatus.CANCELLED);
    expect(updatedReservation.previous_status).toBe(ReservationStatus.INACTIVE);
    expect(updatedPayment.payment_status).toBe(PaymentStatus.CANCELLED);
  });

  describe('EMAIL reservations', () => {
    async function statusesOf(fixture: {
      paymentId: string;
      reservationId: string;
    }) {
      const reservation = await ctx
        .knex('reservations')
        .where({ id: fixture.reservationId })
        .first();
      const payment = await ctx
        .knex('payments')
        .where({ id: fixture.paymentId })
        .first();
      return {
        payment: payment.payment_status,
        reservation: reservation.status,
      };
    }

    it('keeps an EMAIL reservation that is past the cutoff but within the EMAIL cutoff', async () => {
      const fixture = await seedStaleReservationWithPayment(ctx.knex, {
        ageMinutes: 120,
        sessionType: SessionType.EMAIL,
      });

      const result = await service.cancelStaleReservationsAndPayments(60, 180);

      expect(result.reservations_updated).toBe(0);
      expect(await statusesOf(fixture)).toEqual({
        payment: PaymentStatus.PENDING,
        reservation: ReservationStatus.INACTIVE,
      });
    });

    it('cancels an EMAIL reservation once it is past the EMAIL cutoff', async () => {
      const fixture = await seedStaleReservationWithPayment(ctx.knex, {
        ageMinutes: 120,
        sessionType: SessionType.EMAIL,
      });

      const result = await service.cancelStaleReservationsAndPayments(60, 90);

      expect(result.reservations_updated).toBe(1);
      expect(await statusesOf(fixture)).toEqual({
        payment: PaymentStatus.CANCELLED,
        reservation: ReservationStatus.CANCELLED,
      });
    });

    it('treats an EMAIL reservation like any other when no EMAIL cutoff is given', async () => {
      const fixture = await seedStaleReservationWithPayment(ctx.knex, {
        ageMinutes: 120,
        sessionType: SessionType.EMAIL,
      });

      const result = await service.cancelStaleReservationsAndPayments(60);

      expect(result.reservations_updated).toBe(1);
      expect((await statusesOf(fixture)).reservation).toBe(
        ReservationStatus.CANCELLED,
      );
    });

    it('does not extend the cutoff of a CALL reservation', async () => {
      const fixture = await seedStaleReservationWithPayment(ctx.knex, {
        ageMinutes: 120,
        sessionType: SessionType.CALL,
      });

      const result = await service.cancelStaleReservationsAndPayments(60, 180);

      expect(result.reservations_updated).toBe(1);
      expect((await statusesOf(fixture)).reservation).toBe(
        ReservationStatus.CANCELLED,
      );
    });
  });
});
