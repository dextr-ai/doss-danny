import { Payment } from '@/dtos/Payment';
import { CancellationSource } from '@/dtos/enum/CancellationSource';
import { PaymentStatus } from '@/dtos/enum/PaymentStatus';
import { ReservationPaymentStatus } from '@/dtos/enum/ReservationPaymentStatus';
import { ReservationStatus } from '@/dtos/enum/ReservationStatus';
import { SessionType } from '@/dtos/enum/SessionType';
import { ResNexusService } from '@/resNexus/service/reservation/reservationService';
import paymentServiceSingleton from '@/services/payment/paymentService';
import { installPgMemTestContext } from '@/test/db/createPgMemTestContext';
import {
  ageReservationAndPayment,
  RESERVATION_FLOW_FIXTURE_IDS,
} from '@/test/fixtures/reservationFlowFixture';
import {
  defaultStayDates,
  seedReservation,
} from '@/test/fixtures/reservationSeedFixture';
import { TestPaymentServiceBundle } from '@/test/stubs/createTestPaymentService';
import { createTestRoomReservationService } from '@/test/stubs/createTestRoomReservationService';
import { PaymentProvider, PmsProvider } from '@/types/enums';
import { randomUUID } from 'crypto';
import dayjs from 'dayjs';
import {
  effectivePaymentProviderForReservation,
  RoomReservationService,
} from '../roomReservationService';

/**
 * Guards for ResNexus-native payments. Each one keeps a
 * `payment_provider = 'resnexus'` hotel off a Stripe code path it would
 * otherwise fall through to.
 */
const RESNEXUS_AUTO_CHARGE_SKIP = {
  success: true,
  message: 'Auto-charge is handled by ResNexus',
};

describe('ResNexus-native payment guards', () => {
  const ctx = installPgMemTestContext();
  const { hotelId } = RESERVATION_FLOW_FIXTURE_IDS;
  let service: RoomReservationService;
  let paymentBundle: TestPaymentServiceBundle;
  // The default ResNexus stub is a Proxy that mints a fresh jest.fn() on every
  // property read, so a `not.toHaveBeenCalled()` against it always passes. Use
  // a real spy instead.
  let callModifyReservationAPI: jest.Mock;

  beforeEach(async () => {
    await ctx.knex('hotels').where({ id: hotelId }).update({
      payment_provider: PaymentProvider.RESNEXUS,
      pms_provider: PmsProvider.RESNEXUS,
      updated_at: new Date(),
    });

    callModifyReservationAPI = jest.fn().mockResolvedValue(undefined);
    const resNexusStub = new Proxy(
      { callModifyReservationAPI } as Record<string, jest.Mock>,
      {
        get(target, property: string) {
          if (property === 'then') {
            return undefined;
          }
          if (!(property in target)) {
            target[property] = jest.fn().mockResolvedValue(undefined);
          }
          return target[property];
        },
      },
    );
    ({ service, paymentBundle } = createTestRoomReservationService({
      externalStubs: {
        resNexusService: resNexusStub as unknown as ResNexusService,
      },
      knex: ctx.knex,
    }));
  });

  describe('setupAutoCharge', () => {
    it('skips auto-charge and creates no Stripe invoice', async () => {
      const result = await service.setupAutoCharge('BK-ANY', hotelId, {
        is_enabled: true,
      });

      expect(result).toEqual(RESNEXUS_AUTO_CHARGE_SKIP);
      expect(paymentBundle.stripeService.createInvoice).not.toHaveBeenCalled();
    });

    it('still refuses when the hotel takes no payment at all', async () => {
      await ctx
        .knex('hotels')
        .where({ id: hotelId })
        .update({ payment_provider: PaymentProvider.NOT_APPLICABLE });

      await expect(
        service.setupAutoCharge('BK-ANY', hotelId, { is_enabled: true }),
      ).rejects.toThrow(/does not require payment/);
    });
  });

  describe('updateResnexusNotesForPaymentUpdate', () => {
    // A reservation complete enough that the notes push is actually reached:
    // anything missing makes the per-reservation loop bail early, which would
    // make these assertions pass whether or not the guard exists.
    async function buildNotifiableReservation(
      paymentProvider: PaymentProvider,
    ) {
      const seeded = await seedReservation(ctx.knex, {
        ...defaultStayDates(),
        firstName: 'Ada',
        lastName: 'Lovelace',
      });
      const hotel = await ctx.knex('hotels').where({ id: hotelId }).first();

      // The notes body is built from a payment summary, so an unpaid
      // reservation never reaches the ResNexus call.
      const paymentId = randomUUID();
      const now = new Date();
      await ctx.knex('payments').insert({
        amount_charged: 50,
        created_at: now,
        currency: 'USD',
        hotel_id: hotelId,
        id: paymentId,
        payment_provider: paymentProvider,
        payment_status: PaymentStatus.COMPLETED,
        updated_at: now,
      });
      await ctx.knex('payment_reservations').insert({
        created_at: now,
        id: randomUUID(),
        payment_id: paymentId,
        reservation_id: seeded.reservationId,
        updated_at: now,
      });

      return {
        ...seeded,
        booking_id: seeded.bookingId,
        business_id: Number(RESERVATION_FLOW_FIXTURE_IDS.businessId),
        check_in: seeded.checkIn,
        check_out: seeded.checkOut,
        hotel: { ...hotel, payment_provider: paymentProvider },
        hotel_id: hotelId,
        id: seeded.reservationId,
        pms_provider: PmsProvider.RESNEXUS,
        quote: {
          amount_charged: 50,
          base_rate: 90,
          fees: 0,
          quote_object: { raw_response: { base_rate: 90 } },
          taxes: 10,
        },
      } as never;
    }

    it('does not push partner notes when ResNexus owns the ledger', async () => {
      await service.updateResnexusNotesForPaymentUpdate([
        await buildNotifiableReservation(PaymentProvider.RESNEXUS),
      ]);

      expect(callModifyReservationAPI).not.toHaveBeenCalled();
    });

    it('still pushes partner notes for a ResNexus hotel paying via Stripe', async () => {
      await service.updateResnexusNotesForPaymentUpdate([
        await buildNotifiableReservation(PaymentProvider.STRIPE),
      ]);

      expect(callModifyReservationAPI).toHaveBeenCalledTimes(1);
    });

    it('keeps the length-of-stay discount line when the notes are rewritten', async () => {
      const reservation = (await buildNotifiableReservation(
        PaymentProvider.STRIPE,
      )) as unknown as Record<string, Record<string, unknown>>;
      reservation.quote.platform_pricing = {
        length_of_stay_discount_incl_tax: 15,
      };

      await service.updateResnexusNotesForPaymentUpdate([reservation as never]);

      expect(callModifyReservationAPI).toHaveBeenCalledWith(
        expect.objectContaining({
          notes_from_partner: expect.stringContaining(
            'Dextr length-of-stay discount applied = $15.00 (incl. tax)',
          ),
        }),
      );
    });
  });
  // The fixture hotel is a ResNexus PMS property, which is what both sides of
  // this comparison have in common. Only who takes the money differs, so each
  // test runs the same step twice and asserts where the two part company.
  //
  // Link creation itself is not compared here: the pg-mem harness replaces the
  // provider factory with a single stub, so both providers mint the same link.
  // That mapping is covered in services/payment/__tests__.
  describe('same ResNexus PMS hotel, Stripe payments vs ResNexus-native', () => {
    async function createReservationUnder(paymentProvider: PaymentProvider) {
      await ctx.knex('hotels').where({ id: hotelId }).update({
        payment_provider: paymentProvider,
        updated_at: new Date(),
      });

      const created = await service.createSingleRoomReservation(
        {
          check_in: dayjs().add(7, 'day').format('YYYY-MM-DD'),
          check_out: dayjs().add(9, 'day').format('YYYY-MM-DD'),
          customer_first_name: 'Ada',
          customer_last_name: 'Lovelace',
          customer_phone_number: '+15559876543',
          num_adults: 2,
          room_id: 101,
          session_type: SessionType.SMS,
        },
        '+15559876543',
        RESERVATION_FLOW_FIXTURE_IDS.assistantPhoneNumber,
        '77777777-7777-7777-7777-777777777777',
        SessionType.SMS,
      );

      const paymentRow = created.payments[0]
        ? await ctx
            .knex('payments')
            .where({ id: created.payments[0].id })
            .first()
        : undefined;

      return { created, paymentRow };
    }

    async function expire(created: { id: string }, paymentId: string) {
      await ageReservationAndPayment(ctx.knex, created.id, paymentId, 120);
      await service.cancelStaleReservationsAndPayments(60);
      return ctx.knex('payments').where({ id: paymentId }).first();
    }

    // One reservation per test: the harness stub mints a fixed payment_link_id,
    // so a second reservation in the same test collides on it.
    it('expires the Stripe link by calling Stripe', async () => {
      const { created, paymentRow } = await createReservationUnder(
        PaymentProvider.STRIPE,
      );
      const expired = await expire(created, paymentRow.id);

      expect(
        paymentBundle.stripeService.deactivatePaymentResources,
      ).toHaveBeenCalledTimes(1);
      expect(expired.payment_link_disabled).toBe(true);
      expect(expired.payment_status).toBe(PaymentStatus.CANCELLED);
    });

    it('creates no payment or link for the ResNexus-native hotel, and expires it without Stripe', async () => {
      const { created, paymentRow } = await createReservationUnder(
        PaymentProvider.RESNEXUS,
      );

      expect(paymentRow).toBeUndefined();
      expect(created.payment_status).toBe(
        ReservationPaymentStatus.EXTERNALLY_MANAGED,
      );

      await ctx
        .knex('reservations')
        .where({ id: created.id })
        .update({ created_at: dayjs().subtract(2, 'hour').toDate() });
      await service.cancelStaleReservationsAndPayments(60);
      await service.cancelStaleNoPaymentReservations(60);

      const reservation = await ctx
        .knex('reservations')
        .where({ id: created.id })
        .first();
      expect(reservation.status).toBe(ReservationStatus.CANCELLED);
      expect(
        paymentBundle.stripeService.deactivatePaymentResources,
      ).not.toHaveBeenCalled();
    });

    it('does not expire a booking while its card submission is booking it', async () => {
      const { created } = await createReservationUnder(
        PaymentProvider.RESNEXUS,
      );
      await ctx
        .knex('reservations')
        .where({ id: created.id })
        .update({
          created_at: dayjs().subtract(2, 'hour').toDate(),
          pms_booking_claimed_at: new Date(),
        });

      await service.cancelStaleReservationsAndPayments(60);
      await service.cancelStaleNoPaymentReservations(60);

      const reservation = await ctx
        .knex('reservations')
        .where({ id: created.id })
        .first();
      expect(reservation.status).toBe(ReservationStatus.INACTIVE);
    });

    it('does not expire a booking whose card submission starts after the stale query', async () => {
      const { created } = await createReservationUnder(
        PaymentProvider.RESNEXUS,
      );
      await ctx
        .knex('reservations')
        .where({ id: created.id })
        .update({ created_at: dayjs().subtract(2, 'hour').toDate() });

      const repository = service['reservationRepository'];
      const findStale = repository.findStaleReservations.bind(repository);
      jest
        .spyOn(repository, 'findStaleReservations')
        .mockImplementationOnce(async (...args) => {
          const stale = await findStale(...args);
          await repository.claimForPmsBooking(
            [created.id],
            dayjs().subtract(5, 'minute').toDate(),
          );
          return stale;
        });

      await service.cancelStaleReservationsAndPayments(60);

      const reservation = await ctx
        .knex('reservations')
        .where({ id: created.id })
        .first();
      expect(reservation.status).toBe(ReservationStatus.INACTIVE);
      expect(reservation.pms_booking_claimed_at).not.toBeNull();
    });

    it('keeps Dextr auto-charge for the Stripe hotel', async () => {
      const { created } = await createReservationUnder(PaymentProvider.STRIPE);
      // The Stripe invoice path runs on the app's own db connection, which
      // pg-mem does not back, so only the routing decision is asserted here.
      const stripeAutoCharge = jest
        .spyOn(service as any, 'setupAutoChargeStripe')
        .mockResolvedValue({ success: true, message: 'Auto-charge scheduled' });

      const result = await service.setupAutoCharge(
        created.booking_id,
        hotelId,
        { is_enabled: true },
      );

      expect(result).not.toEqual(RESNEXUS_AUTO_CHARGE_SKIP);
      expect(stripeAutoCharge).toHaveBeenCalledWith(
        created.booking_id,
        hotelId,
        { is_enabled: true },
        undefined,
      );
    });

    it('hands auto-charge to ResNexus for the native hotel', async () => {
      const { created } = await createReservationUnder(
        PaymentProvider.RESNEXUS,
      );

      await expect(
        service.setupAutoCharge(created.booking_id, hotelId, {
          is_enabled: true,
        }),
      ).resolves.toEqual(RESNEXUS_AUTO_CHARGE_SKIP);
      expect(paymentBundle.stripeService.createInvoice).not.toHaveBeenCalled();
    });
  });
  // payment_provider can be flipped to 'resnexus' at any time. Bookings Dextr
  // took a Stripe payment for before the flip still have their money and their
  // auto-charge invoice on Stripe, so they must keep the Stripe paths.
  describe('hotel switched to ResNexus-native after a Stripe booking', () => {
    const INVOICE_ID = 'in_pre_switch';

    // A Stripe payment holds the auto-charge invoice as its payment_link_id,
    // as setupAutoChargeStripe stores it.
    async function seedBooking(
      paymentStatus: ReservationPaymentStatus,
      paymentProviders: PaymentProvider[] = [PaymentProvider.STRIPE],
    ) {
      const seeded = await seedReservation(ctx.knex, {
        ...defaultStayDates(),
        firstName: 'Ada',
        lastName: 'Lovelace',
      });
      await ctx.knex('customers').where({ id: seeded.customerId }).update({
        email: 'ada@example.com',
        payment_provider_customer_id: 'cus_pre_switch',
      });
      await ctx
        .knex('reservations')
        .where({ id: seeded.reservationId })
        .update({
          auto_charge: { is_enabled: true, invoice_id: INVOICE_ID },
          payment_status: paymentStatus,
          pms_provider: PmsProvider.RESNEXUS,
        });

      if (paymentStatus === ReservationPaymentStatus.EXTERNALLY_MANAGED) {
        return seeded;
      }
      for (const paymentProvider of paymentProviders) {
        const now = new Date();
        const paymentId = randomUUID();
        await ctx.knex('payments').insert({
          amount_charged: 50,
          created_at: now,
          currency: 'USD',
          hotel_id: hotelId,
          id: paymentId,
          payment_link_id:
            paymentProvider === PaymentProvider.STRIPE ? INVOICE_ID : null,
          payment_provider: paymentProvider,
          payment_status: PaymentStatus.COMPLETED,
          updated_at: now,
        });
        await ctx.knex('payment_reservations').insert({
          created_at: now,
          id: randomUUID(),
          payment_id: paymentId,
          reservation_id: seeded.reservationId,
          updated_at: now,
        });
      }
      return seeded;
    }

    // pg-mem hands jsonb back as a string, so auto_charge.is_enabled would read
    // as undefined and every auto-charge branch would be skipped.
    beforeEach(() => {
      const repository = service['reservationRepository'] as any;
      const convertToDTO = repository.convertToDTO.bind(repository);
      jest.spyOn(repository, 'convertToDTO').mockImplementation((row: any) => {
        const dto = convertToDTO(row);
        if (typeof dto.auto_charge === 'string') {
          dto.auto_charge = JSON.parse(dto.auto_charge);
        }
        return dto;
      });
    });

    // stripeService.getInvoiceByInvoiceId is not stubbed, so stop at the
    // PaymentService call that would reach Stripe.
    function spyOnStripeDisable() {
      return jest
        .spyOn(paymentBundle.paymentService, 'disableAutoCharge')
        .mockResolvedValue({ id: INVOICE_ID } as never);
    }

    it('disables the Stripe auto-charge invoice when a pre-switch booking is cancelled', async () => {
      const { bookingId } = await seedBooking(
        ReservationPaymentStatus.PARTIALLY_PAID,
      );
      const disableAutoCharge = spyOnStripeDisable();

      await service.updateReservationStatus(
        bookingId,
        ReservationStatus.CANCELLED,
        hotelId,
        undefined,
        CancellationSource.PMS,
      );

      expect(disableAutoCharge).toHaveBeenCalledWith(INVOICE_ID, undefined);
    });

    it('disables the Stripe invoice on cancel when the booking also has a Shift4 payment', async () => {
      const { bookingId } = await seedBooking(
        ReservationPaymentStatus.PARTIALLY_PAID,
        [PaymentProvider.SHIFT4, PaymentProvider.STRIPE],
      );
      const disableAutoCharge = spyOnStripeDisable();

      await service.updateReservationStatus(
        bookingId,
        ReservationStatus.CANCELLED,
        hotelId,
        undefined,
        CancellationSource.PMS,
      );

      expect(disableAutoCharge).toHaveBeenCalledWith(INVOICE_ID, undefined);
    });

    it('records a direct charge on a pre-switch booking as a Stripe payment', async () => {
      const { bookingId, reservationId } = await seedBooking(
        ReservationPaymentStatus.PARTIALLY_PAID,
      );
      spyOnStripeDisable();

      const result = await service.chargeReservationImmediately(
        bookingId,
        hotelId,
        { amount: 40 } as never,
      );

      expect(result.success).toBe(true);
      expect(
        paymentBundle.stripeService.createPaymentIntent,
      ).toHaveBeenCalled();
      const charged = await ctx
        .knex('payments')
        .join(
          'payment_reservations',
          'payments.id',
          'payment_reservations.payment_id',
        )
        .where({
          'payment_reservations.reservation_id': reservationId,
          'payments.id': result.payment_id,
        })
        .first();
      expect(charged.payment_provider).toBe(PaymentProvider.STRIPE);
    });

    it('sends a direct charge on a pre-switch Shift4 booking to Shift4', async () => {
      const { bookingId } = await seedBooking(
        ReservationPaymentStatus.PARTIALLY_PAID,
        [PaymentProvider.SHIFT4],
      );
      const chargeShift4 = jest
        .spyOn(service as any, 'chargeReservationImmediatelyShift4')
        .mockResolvedValue({ success: true, transactionCommitted: false });

      await service.chargeReservationImmediately(bookingId, hotelId, {
        amount: 40,
      } as never);

      expect(chargeShift4).toHaveBeenCalled();
      expect(
        paymentBundle.stripeService.createPaymentIntent,
      ).not.toHaveBeenCalled();
    });

    it('records a new auto-charge invoice on a pre-switch booking as a Stripe payment', async () => {
      const { bookingId } = await seedBooking(
        ReservationPaymentStatus.PARTIALLY_PAID,
      );
      const { paymentService } = paymentBundle;
      jest
        .spyOn(paymentService, 'getInvoiceByInvoiceId')
        .mockRejectedValue(new Error('no such invoice'));
      const createInvoice = jest
        .spyOn(paymentService, 'createInvoice')
        .mockResolvedValue({ id: 'in_new' } as never);
      jest
        .spyOn(paymentService, 'createInvoiceItem')
        .mockResolvedValue({} as never);
      // setupAutoChargeStripe creates the payment through the module singleton,
      // which is not bound to the pg-mem database.
      const createPayment = jest
        .spyOn(paymentServiceSingleton, 'createPaymentWithoutLink')
        .mockResolvedValue({ id: randomUUID() } as never);
      jest
        .spyOn(paymentService, 'updatePaymentById')
        .mockResolvedValue({} as never);

      await service.setupAutoCharge(bookingId, hotelId, {
        is_enabled: true,
        amount: 30,
        finalizes_at: dayjs().add(1, 'day').toISOString(),
      } as never);

      expect(createPayment).toHaveBeenCalledWith(
        expect.objectContaining({
          payment_provider: PaymentProvider.STRIPE,
          metadata: expect.objectContaining({
            payment_provider: PaymentProvider.STRIPE,
          }),
        }),
      );
      expect(createInvoice).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({
            payment_provider: PaymentProvider.STRIPE,
          }),
        }),
      );
    });

    it('still pushes partner notes for a pre-switch booking', async () => {
      const { bookingId } = await seedBooking(
        ReservationPaymentStatus.PARTIALLY_PAID,
      );
      const reservations = await service.getReservationsByBookingId(
        bookingId,
        hotelId,
      );
      expect(reservations[0].hotel?.payment_provider).toBe(
        PaymentProvider.RESNEXUS,
      );

      // seedReservation writes no quote or guest address, both of which the
      // notes push needs. Fill the quote and leave the guest off, as above.
      await service.updateResnexusNotesForPaymentUpdate([
        {
          ...reservations[0],
          customer: undefined,
          quote: {
            amount_charged: 50,
            base_rate: 90,
            fees: 0,
            quote_object: { raw_response: { base_rate: 90 } },
            taxes: 10,
          },
        } as never,
      ]);

      expect(callModifyReservationAPI).toHaveBeenCalledTimes(1);
    });

    it('leaves EXTERNALLY_MANAGED bookings to ResNexus', async () => {
      const { bookingId } = await seedBooking(
        ReservationPaymentStatus.EXTERNALLY_MANAGED,
      );
      const disableAutoCharge = spyOnStripeDisable();

      await expect(
        service.setupAutoCharge(bookingId, hotelId, { is_enabled: false }),
      ).resolves.toEqual(RESNEXUS_AUTO_CHARGE_SKIP);
      await expect(
        service.chargeReservationImmediately(bookingId, hotelId, {
          amount: 40,
        } as never),
      ).rejects.toThrow(/paid directly to the property/);
      await service.updateResnexusNotesForPaymentUpdate(
        await service.getReservationsByBookingId(bookingId, hotelId),
      );
      await service.updateReservationStatus(
        bookingId,
        ReservationStatus.CANCELLED,
        hotelId,
        undefined,
        CancellationSource.PMS,
      );

      expect(disableAutoCharge).not.toHaveBeenCalled();
      expect(
        paymentBundle.stripeService.createPaymentIntent,
      ).not.toHaveBeenCalled();
      expect(callModifyReservationAPI).not.toHaveBeenCalled();
    });
  });
});

describe('effectivePaymentProviderForReservation', () => {
  const resNexusHotel = { payment_provider: PaymentProvider.RESNEXUS };
  const payment = (id: string, payment_provider: PaymentProvider) =>
    ({ id, payment_provider }) as Payment;
  const shift4 = payment('pay-shift4', PaymentProvider.SHIFT4);
  const stripe = payment('pay-stripe', PaymentProvider.STRIPE);

  it('uses the provider of the payment that owns the auto-charge, whatever the order', () => {
    expect(
      effectivePaymentProviderForReservation(resNexusHotel, {
        payment_status: ReservationPaymentStatus.PARTIALLY_PAID,
        payments: [shift4, stripe],
        auto_charge: { is_enabled: true, payment_id: 'pay-stripe' },
      }),
    ).toBe(PaymentProvider.STRIPE);
  });

  it('uses the payment holding the invoice of an invoice-only Stripe auto-charge', () => {
    expect(
      effectivePaymentProviderForReservation(resNexusHotel, {
        payment_status: ReservationPaymentStatus.PARTIALLY_PAID,
        payments: [shift4, { ...stripe, payment_link_id: 'in_stripe' }],
        auto_charge: { is_enabled: true, invoice_id: 'in_stripe' },
      }),
    ).toBe(PaymentProvider.STRIPE);
  });

  it('falls back to the first non-ResNexus payment without an auto-charge', () => {
    expect(
      effectivePaymentProviderForReservation(resNexusHotel, {
        payment_status: ReservationPaymentStatus.PARTIALLY_PAID,
        payments: [payment('pay-rn', PaymentProvider.RESNEXUS), shift4],
      }),
    ).toBe(PaymentProvider.SHIFT4);
  });
});
