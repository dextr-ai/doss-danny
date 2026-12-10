/* global beforeEach, describe, expect, it */
import { ReservationLookupSource } from '@/dtos/enum/ReservationLookupSource';
import { ReservationSource } from '@/dtos/enum/ReservationSource';
import { ReservationStatus } from '@/dtos/enum/ReservationStatus';
import { SessionType } from '@/dtos/enum/SessionType';
import { Reservation as ReservationDTO } from '@/dtos/Reservation';
import { BookedRate } from '@/pms/types/IPMSReservationService';
import { installPgMemTestContext } from '@/test/db/createPgMemTestContext';
import { RESERVATION_FLOW_FIXTURE_IDS } from '@/test/fixtures/reservationFlowFixture';
import {
  defaultStayDates,
  seedReservation,
} from '@/test/fixtures/reservationSeedFixture';
import { createTestRoomReservationService } from '@/test/stubs/createTestRoomReservationService';
import { StubPmsReservationService } from '@/test/stubs/StubPmsReservationService';
import { PmsProvider } from '@/types/enums';
import { RoomReservationService } from '../roomReservationService';

const CALLER_PHONE = '+15559876543';
const ASSISTANT_PHONE = RESERVATION_FLOW_FIXTURE_IDS.assistantPhoneNumber;
const NON_REFUNDABLE =
  'Cyber November Deal: Save 40% at the Marlo Solvang (Non-Refundable)';
const MARLO_RATE_CODE_CONFIG = {
  public_rate_plans: true,
  quote_all_rate_plans: true,
  full_deposit: [NON_REFUNDABLE.toUpperCase()],
};

/** A Cloudbeds booking made on the hotel's website, as the PMS lookup maps it. */
function websiteBooking(externalId: string): ReservationDTO {
  return {
    id: externalId,
    booking_id: externalId,
    external_id: externalId,
    external_public_id: externalId,
    phone_number: '+15550002222',
    type: SessionType.EXTERNAL,
    room_id: 77471000662212,
    room_type: 'Skagen Sol King',
    business_id: RESERVATION_FLOW_FIXTURE_IDS.businessId,
    hotel_id: RESERVATION_FLOW_FIXTURE_IDS.hotelId,
    pms_provider: PmsProvider.CLOUDBEDS,
    status: ReservationStatus.ACTIVE,
    check_in: new Date('2026-11-27'),
    check_out: new Date('2026-11-28'),
    num_adults: 2,
    num_children: 0,
    rate_code: '77471000662212',
    customer: {
      first_name: 'Alexis',
      last_name: 'Fairweather',
      phone_number: '+15550002222',
      hotel_id: RESERVATION_FLOW_FIXTURE_IDS.hotelId,
    },
    hotel: null,
    hotel_configuration: null,
    channel: null,
    payments: null,
    quote: null,
    discount: null,
    reservation_source: ReservationSource.DIRECT_HOTEL_RESERVATION,
  };
}

describe('RoomReservationService.getReservationDetails booked rate of Cloudbeds bookings made outside Daisy', () => {
  const ctx = installPgMemTestContext();
  let service: RoomReservationService;
  let pms: StubPmsReservationService;

  const setPmsProvider = (pmsProvider: PmsProvider) =>
    ctx
      .knex('hotels')
      .where({ id: RESERVATION_FLOW_FIXTURE_IDS.hotelId })
      .update({ pms_provider: pmsProvider });

  const setRateCodeConfig = (rateCodeConfig: Record<string, unknown> | null) =>
    ctx
      .knex('hotel_configurations')
      .where({ hotel_id: RESERVATION_FLOW_FIXTURE_IDS.hotelId })
      .update({
        rate_code_config: rateCodeConfig
          ? JSON.stringify(rateCodeConfig)
          : null,
      });

  const bookedRates = (entries: [string, BookedRate][]) =>
    pms.getBookedRates.mockResolvedValue(new Map(entries));

  const lookUpById = (bookingId: string, source?: ReservationLookupSource) =>
    service.getReservationDetails(
      CALLER_PHONE,
      ASSISTANT_PHONE,
      bookingId,
      undefined,
      undefined,
      undefined,
      undefined,
      source,
    );

  beforeEach(async () => {
    pms = new StubPmsReservationService();
    service = createTestRoomReservationService({
      knex: ctx.knex,
      externalStubs: { pmsReservationService: pms },
    }).service;
    await setPmsProvider(PmsProvider.CLOUDBEDS);
    await setRateCodeConfig(MARLO_RATE_CODE_CONFIG);
  });

  it('adds the booked rate and what the booking costs, has paid and owes', async () => {
    pms.lookupReservationsById.mockResolvedValue([
      websiteBooking('7000000000001'),
    ]);
    bookedRates([
      [
        '7000000000001',
        {
          ratePlans: [NON_REFUNDABLE],
          total: 474.54,
          paid: 474.54,
          balance: 0,
        },
      ],
    ]);

    const [result] = await lookUpById('7000000000001');

    expect(result).toMatchObject({
      external_id: '7000000000001',
      type: SessionType.EXTERNAL,
      booked_rate: NON_REFUNDABLE,
      total: 474.54,
      paid: 474.54,
      balance: 0,
    });
    expect(result.rate_code).toBe('77471000662212');
    expect(pms.getBookedRates).toHaveBeenCalledWith(
      expect.objectContaining({ id: RESERVATION_FLOW_FIXTURE_IDS.hotelId }),
      ['7000000000001'],
      2_500,
    );
  });

  it('reads every booking of one lookup in one call, and names each distinct plan once', async () => {
    pms.lookupReservationsById.mockResolvedValue([
      websiteBooking('7000000000001'),
      websiteBooking('7000000000002'),
    ]);
    bookedRates([
      [
        '7000000000001',
        { ratePlans: ['Book Direct', null, 'Book Direct'], total: 690.12 },
      ],
      ['7000000000002', { ratePlans: [null], balance: 238 }],
    ]);

    const results = await lookUpById('7000000000001');

    expect(pms.getBookedRates).toHaveBeenCalledTimes(1);
    expect(pms.getBookedRates).toHaveBeenCalledWith(
      expect.anything(),
      ['7000000000001', '7000000000002'],
      2_500,
    );
    expect(results[0]).toMatchObject({
      booked_rate: 'Book Direct; Standard rate',
      total: 690.12,
    });
    expect(results[0]).not.toHaveProperty('paid');
    expect(results[1]).toMatchObject({
      booked_rate: 'Standard rate',
      balance: 238,
    });
  });

  it('still answers, without the new fields, when Cloudbeds fails or leaves a booking out', async () => {
    pms.lookupReservationsById.mockResolvedValue([
      websiteBooking('7000000000001'),
    ]);

    pms.getBookedRates.mockRejectedValue(new Error('timed out after 4000ms'));
    const [afterFailure] = await lookUpById('7000000000001');

    bookedRates([]);
    const [leftOut] = await lookUpById('7000000000001');

    for (const result of [afterFailure, leftOut]) {
      expect(result.external_id).toBe('7000000000001');
      for (const field of ['booked_rate', 'total', 'paid', 'balance']) {
        expect(result).not.toHaveProperty(field);
      }
    }
  });

  it("keeps a Daisy booking's own rate_code and asks Cloudbeds nothing for it", async () => {
    const fixture = await seedReservation(ctx.knex, {
      ...defaultStayDates(),
      firstName: 'Jordan',
      lastName: 'Okafor',
    });
    await ctx
      .knex('reservations')
      .where({ id: fixture.reservationId })
      .update({ rate_code: 'Book Direct' });

    const [result] = await lookUpById(fixture.bookingId);

    expect(result.rate_code).toBe('Book Direct');
    expect(result).not.toHaveProperty('booked_rate');
    expect(pms.getBookedRates).not.toHaveBeenCalled();
  });

  it('asks nothing for door-code lookups or other PMSs', async () => {
    pms.lookupReservationsById.mockResolvedValue([
      websiteBooking('7000000000001'),
    ]);

    await lookUpById('7000000000001', ReservationLookupSource.DOOR_CODE);
    await setPmsProvider(PmsProvider.STAYNTOUCH);
    const [result] = await lookUpById('7000000000001');

    expect(result.external_id).toBe('7000000000001');
    expect(pms.getBookedRates).not.toHaveBeenCalled();
  });

  it.each([
    [
      'public rate plans but no full_deposit (Gather)',
      { public_rate_plans: true },
    ],
    [
      'an empty full_deposit list',
      { public_rate_plans: true, full_deposit: [] },
    ],
    ['no rate_code_config', null],
  ])(
    'a Cloudbeds hotel with %s answers as today, asking Cloudbeds nothing more',
    async (_label, rateCodeConfig) => {
      await setRateCodeConfig(rateCodeConfig);
      pms.lookupReservationsById.mockResolvedValue([
        websiteBooking('7000000000001'),
      ]);

      const [result] = await lookUpById('7000000000001');

      expect(result).toMatchObject({
        external_id: '7000000000001',
        rate_code: '77471000662212',
      });
      for (const field of ['booked_rate', 'total', 'paid', 'balance']) {
        expect(result).not.toHaveProperty(field);
      }
      expect(pms.getBookedRates).not.toHaveBeenCalled();
    },
  );
});
