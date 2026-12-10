jest.mock('@/utils/kpiLogger', () => ({
  ...jest.requireActual('@/utils/kpiLogger'),
  logKpi: jest.fn(),
}));

import { CloudbedsClient } from '@/cloudbeds/client/CloudbedsClient';
import { CloudbedsReservationService } from '@/cloudbeds/services/reservationService';
import { Reservation as ReservationDTO } from '@/dtos/Reservation';
import { ReservationStatus } from '@/dtos/enum/ReservationStatus';
import { SessionType } from '@/dtos/enum/SessionType';
import { NoDataError } from '@/errors/NoDataError';
import { PMSServiceFactory } from '@/pms/PMSServiceFactory';
import { installPgMemTestContext } from '@/test/db/createPgMemTestContext';
import { RESERVATION_FLOW_FIXTURE_IDS } from '@/test/fixtures/reservationFlowFixture';
import {
  defaultStayDates,
  seedReservation,
} from '@/test/fixtures/reservationSeedFixture';
import { createTestRoomReservationService } from '@/test/stubs/createTestRoomReservationService';
import { PmsProvider } from '@/types/enums';
import { KpiStat, logKpi } from '@/utils/kpiLogger';
import { RoomReservationService } from '../roomReservationService';

const CALLER_PHONE = '+15559876543';
const ASSISTANT_PHONE = RESERVATION_FLOW_FIXTURE_IDS.assistantPhoneNumber;

function cloudbedsReservation(
  externalId: string,
  checkOut: string,
  overrides: Partial<ReservationDTO> = {},
): ReservationDTO {
  return {
    id: externalId,
    booking_id: externalId,
    external_id: externalId,
    external_public_id: externalId,
    phone_number: '+15550002222',
    type: SessionType.EXTERNAL,
    room_id: 683051,
    room_type: 'Adventurer King',
    business_id: RESERVATION_FLOW_FIXTURE_IDS.businessId,
    hotel_id: RESERVATION_FLOW_FIXTURE_IDS.hotelId,
    pms_provider: PmsProvider.CLOUDBEDS,
    status: ReservationStatus.ACTIVE,
    check_in: new Date('2026-11-10'),
    check_out: new Date(checkOut),
    num_adults: 2,
    num_children: 0,
    customer: {
      first_name: 'Priya',
      last_name: 'Ambalia',
      phone_number: '+15550002222',
      hotel_id: RESERVATION_FLOW_FIXTURE_IDS.hotelId,
    },
    hotel: null,
    hotel_configuration: null,
    channel: null,
    payments: null,
    quote: null,
    discount: null,
    ...overrides,
  };
}

function kpiStats(): string[] {
  return (logKpi as jest.Mock).mock.calls.map(([args]) => args.stat);
}

describe('RoomReservationService.getReservationDetails Cloudbeds spoken-name lookup', () => {
  const ctx = installPgMemTestContext();
  let service: RoomReservationService;
  let cloudbeds: CloudbedsReservationService;
  let findBySpokenName: jest.SpyInstance;
  let lookupById: jest.SpyInstance;
  let exactPmsSearch: jest.SpyInstance;
  let getReservationService: jest.Mock;

  beforeEach(async () => {
    jest.clearAllMocks();
    cloudbeds = new CloudbedsReservationService(new CloudbedsClient());
    findBySpokenName = jest.spyOn(cloudbeds, 'findReservationsBySpokenName');
    lookupById = jest
      .spyOn(cloudbeds, 'lookupReservationsById')
      .mockResolvedValue([]);
    exactPmsSearch = jest
      .spyOn(cloudbeds, 'lookupReservationsByGuestQueryFromPms')
      .mockResolvedValue([]);
    getReservationService = jest.fn().mockResolvedValue(cloudbeds);
    ({ service } = createTestRoomReservationService({
      knex: ctx.knex,
      externalStubs: {
        pmsServiceFactory: {
          getReservationService,
        } as unknown as PMSServiceFactory,
      },
    }));
    await ctx
      .knex('hotels')
      .where({ id: RESERVATION_FLOW_FIXTURE_IDS.hotelId })
      .update({ pms_provider: PmsProvider.CLOUDBEDS });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function lookUp(
    guestName: string,
    checkOutDate?: string,
    reservationIdLastFour?: string,
  ) {
    return service.getReservationDetails(
      CALLER_PHONE,
      ASSISTANT_PHONE,
      undefined,
      undefined,
      guestName,
      checkOutDate,
      reservationIdLastFour,
    );
  }

  it('reads the one stay the spoken name fits again by its id, as a booking-id lookup does', async () => {
    const { checkOut } = defaultStayDates();
    findBySpokenName.mockResolvedValue({
      status: 'found',
      reservations: [cloudbedsReservation('CB-1002', checkOut)],
      exactName: false,
      byCallerId: false,
      candidates: 7,
    });
    lookupById.mockResolvedValue([
      cloudbedsReservation('CB-1002', checkOut, {
        room_name: 'Adventurer 12',
        room_number: '12',
      }),
    ]);

    const results = await lookUp('Balia', checkOut);

    expect(findBySpokenName).toHaveBeenCalledWith(
      expect.objectContaining({ id: RESERVATION_FLOW_FIXTURE_IDS.hotelId }),
      {
        guestName: 'Balia',
        checkOutDate: checkOut,
        reservationIdLastFour: undefined,
        callerPhone: CALLER_PHONE,
      },
    );
    expect(lookupById).toHaveBeenCalledWith(expect.anything(), 'CB-1002');
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      external_id: 'CB-1002',
      room_name: 'Adventurer 12',
      customer: { first_name: 'Priya', last_name: 'Ambalia' },
    });
    expect(kpiStats()).toContain(KpiStat.PmsNameLookupDateFuzzyMatched);
  });

  it('treats a blank id ending from the voice tool as not given', async () => {
    const { checkOut } = defaultStayDates();
    findBySpokenName.mockResolvedValue({
      status: 'found',
      reservations: [cloudbedsReservation('CB-1002', checkOut)],
      exactName: false,
      byCallerId: false,
      candidates: 10,
    });
    lookupById.mockResolvedValue([cloudbedsReservation('CB-1002', checkOut)]);

    const results = await lookUp('Sprable', checkOut, '  ');

    expect(findBySpokenName).toHaveBeenCalledWith(
      expect.objectContaining({ id: RESERVATION_FLOW_FIXTURE_IDS.hotelId }),
      {
        guestName: 'Sprable',
        checkOutDate: checkOut,
        reservationIdLastFour: undefined,
        callerPhone: CALLER_PHONE,
      },
    );
    expect(results).toHaveLength(1);
  });

  it('records a name said exactly as an exact match', async () => {
    const { checkOut } = defaultStayDates();
    findBySpokenName.mockResolvedValue({
      status: 'found',
      reservations: [cloudbedsReservation('CB-1002', checkOut)],
      exactName: true,
      byCallerId: false,
      candidates: 3,
    });

    await expect(lookUp('Ambalia', checkOut)).resolves.toHaveLength(1);
    expect(kpiStats()).toContain(KpiStat.PmsNameLookupDateExactMatched);
  });

  it('returns only first names when different guests fit, so the agent asks which', async () => {
    const { checkOut } = defaultStayDates();
    findBySpokenName.mockResolvedValue({
      status: 'several',
      firstNames: ['John', 'Mary'],
      candidates: 9,
    });

    const results = await lookUp('Smith', checkOut);

    expect(results).toEqual([
      { customer: { first_name: 'John' } },
      { customer: { first_name: 'Mary' } },
    ]);
    expect(lookupById).not.toHaveBeenCalled();
    expect(kpiStats()).toContain(KpiStat.PmsNameLookupSeveral);
  });

  it.each([
    ['nothing fits the name', { status: 'none', candidates: 4 }],
    ["Cloudbeds can't be asked", { status: 'failed' }],
  ])(
    'falls back to the exact last-name search when %s',
    async (_label, outcome) => {
      const { checkIn, checkOut } = defaultStayDates();
      const seeded = await seedReservation(ctx.knex, {
        checkIn,
        checkOut,
        firstName: 'John',
        lastName: 'Smith',
      });
      findBySpokenName.mockResolvedValue(outcome);

      const results = await lookUp('Smith', checkOut);

      expect(results.map((r) => r.id)).toEqual([seeded.reservationId]);
      expect(exactPmsSearch).toHaveBeenCalledWith(expect.anything(), 'Smith');
      expect(kpiStats()).toContain(KpiStat.PmsNameLookupFallbackMatched);
      if (outcome.status === 'failed') {
        expect(kpiStats()).toContain(KpiStat.PmsNameLookupFailed);
      } else {
        expect(kpiStats()).not.toContain(KpiStat.PmsNameLookupFailed);
      }
    },
  );

  it('still narrows the fallback by the check-out date', async () => {
    const { checkIn, checkOut } = defaultStayDates();
    await seedReservation(ctx.knex, {
      checkIn,
      checkOut,
      firstName: 'John',
      lastName: 'Smith',
    });
    findBySpokenName.mockResolvedValue({ status: 'none', candidates: 0 });

    await expect(lookUp('Smith', '2030-01-01')).rejects.toThrow(NoDataError);
    expect(kpiStats()).toContain(KpiStat.PmsNameLookupNotFound);
  });

  it('passes a reservation id ending on to the spoken-name lookup', async () => {
    findBySpokenName.mockResolvedValue({ status: 'none', candidates: 0 });

    await expect(lookUp('Balia', undefined, '6973')).rejects.toThrow(
      NoDataError,
    );
    expect(findBySpokenName).toHaveBeenCalledWith(expect.anything(), {
      guestName: 'Balia',
      checkOutDate: undefined,
      reservationIdLastFour: '6973',
      callerPhone: CALLER_PHONE,
    });
  });

  it('keeps the exact search alone for a name without a date or id ending', async () => {
    const { checkIn, checkOut } = defaultStayDates();
    const seeded = await seedReservation(ctx.knex, {
      checkIn,
      checkOut,
      firstName: 'John',
      lastName: 'Smith',
    });

    const results = await lookUp('Smith');

    expect(results.map((r) => r.id)).toEqual([seeded.reservationId]);
    expect(findBySpokenName).not.toHaveBeenCalled();
  });

  it('keeps the exact search alone on a PMS without the spoken-name lookup', async () => {
    await ctx
      .knex('hotels')
      .where({ id: RESERVATION_FLOW_FIXTURE_IDS.hotelId })
      .update({ pms_provider: PmsProvider.RESNEXUS });
    const pmsWithoutSpokenNames = {
      lookupReservationsByGuestQueryFromPms: jest.fn().mockResolvedValue([]),
    };
    getReservationService.mockResolvedValue(pmsWithoutSpokenNames);
    const { checkIn, checkOut } = defaultStayDates();
    const seeded = await seedReservation(ctx.knex, {
      checkIn,
      checkOut,
      firstName: 'John',
      lastName: 'Smith',
    });

    const results = await lookUp('John Smith', checkOut);

    expect(results.map((r) => r.id)).toEqual([seeded.reservationId]);
    expect(findBySpokenName).not.toHaveBeenCalled();
  });
});
