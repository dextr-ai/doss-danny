/* global afterEach, beforeEach, describe, expect, it, jest, setTimeout */
import { Reservation } from '@/dtos/Reservation';
import { NoDataError } from '@/errors/NoDataError';
import { Hotel } from '@/models/Hotel';
import { HotelConfiguration } from '@/models/HotelConfiguration';
import {
  IPMSReservationService,
  PhoneStay,
  StayHistoryRequest,
} from '@/pms/types/IPMSReservationService';
import {
  displayFirstName,
  LOYAL_GUEST_CACHE_TTL_MS,
  LOYAL_GUEST_INCOMPLETE_CACHE_TTL_MS,
  LoyalGuestService,
} from '@/services/guestLoyalty/loyalGuestService';
import { StubPmsReservationService } from '@/test/stubs/StubPmsReservationService';
import { LoyalGuestConfiguration } from '@/types/hotelConfiguration';
import * as kpiLogger from '@/utils/kpiLogger';
import { KpiStat } from '@/utils/kpiLogger';
import logger from '@/utils/logger';

const CALLER = '19108918338';
const NOW = Date.parse('2026-11-16T15:00:00Z');
const TIMEOUT_MS = 200;

function hotel(id: string, name: string, businessId: string): Hotel {
  return {
    id,
    name,
    business_id: businessId,
    pms_provider: 'cloudbeds',
    timezone: 'America/New_York',
    assistant_phone_number: `+1828555${businessId.slice(-4)}`,
  } as unknown as Hotel;
}

const THE_1850 = hotel(
  'a1850000-0000-4000-8000-000000000001',
  'The 1850 Hotel',
  '316912',
);
const WINDMOOR = hotel(
  'a1850000-0000-4000-8000-000000000002',
  'The Windmoor Hotel',
  '318684',
);
const MANOR = hotel(
  'a1850000-0000-4000-8000-000000000003',
  'The Blowing Rock Manor',
  '16843',
);
const GROUP = [THE_1850, WINDMOOR, MANOR];

function configuration(
  loyalGuest: Partial<LoyalGuestConfiguration> | null,
): HotelConfiguration {
  return {
    call_forwarding_configuration: {
      enabled: true,
      default_phone_number: '+18285550100',
      rules: [],
      loyal_guest: loyalGuest,
    },
  } as unknown as HotelConfiguration;
}

const GROUP_SETTINGS = {
  enabled: true,
  sister_hotel_ids: GROUP.map((h) => h.id),
};

function stay(
  reservationId: string,
  overrides: Partial<PhoneStay> = {},
): PhoneStay {
  return {
    reservationId,
    firstName: 'Sarah',
    isMainGuest: true,
    modifiedAt: '2026-01-01 10:00:00',
    ...overrides,
  };
}

function reservation(
  at: Hotel,
  id: string,
  checkIn: string,
  checkOut: string,
  overrides: Partial<Reservation> = {},
): Reservation {
  return {
    id,
    booking_id: id,
    hotel_id: at.id,
    room_type: 'King Suite',
    room_name: '204',
    check_in: new Date(checkIn),
    check_out: new Date(checkOut),
    phone_number: CALLER,
    customer: {
      first_name: 'Sarah',
      last_name: 'Whitfield',
      email: 'sarah.whitfield@example.com',
      phone_number: CALLER,
    },
    ...overrides,
  } as unknown as Reservation;
}

/** A promise that never settles: a PMS that doesn't answer. */
const never = () => new Promise<never>(() => undefined);

describe('LoyalGuestService', () => {
  let pms: Map<string, StubPmsReservationService>;
  let factory: { getReservationService: jest.Mock };
  let hotels: { getHotelById: jest.Mock };
  let now: number;
  let service: LoyalGuestService;
  let info: jest.SpyInstance;
  let warn: jest.SpyInstance;
  let kpi: jest.SpyInstance;

  beforeEach(() => {
    pms = new Map(GROUP.map((h) => [h.id, new StubPmsReservationService()]));
    factory = {
      getReservationService: jest.fn(async (hotelId: string) => {
        const found = pms.get(hotelId);
        if (!found) throw new NoDataError(`No hotel found with ID: ${hotelId}`);
        return found as unknown as IPMSReservationService;
      }),
    };
    hotels = {
      getHotelById: jest.fn(async (hotelId: string) => {
        const found = GROUP.find((h) => h.id === hotelId);
        if (!found) throw new NoDataError(`No hotel found with ID: ${hotelId}`);
        return found;
      }),
    };
    now = NOW;
    service = new LoyalGuestService(factory, hotels, () => now, TIMEOUT_MS);
    info = jest.spyOn(logger, 'info').mockImplementation(() => logger);
    warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);
    kpi = jest.spyOn(kpiLogger, 'logKpi').mockImplementation(() => undefined);
  });

  afterEach(() => {
    info.mockRestore();
    warn.mockRestore();
    kpi.mockRestore();
  });

  function staysAt(at: Hotel, stays: PhoneStay[], complete = true): void {
    pms
      .get(at.id)!
      .getStayHistoryByPhone.mockResolvedValue({ stays, complete });
  }

  function lookup(
    settings: Partial<LoyalGuestConfiguration> | null = GROUP_SETTINGS,
    request: { callerNumber?: string; includeLastStay?: boolean } = {
      callerNumber: CALLER,
    },
  ) {
    return service.lookup(THE_1850, configuration(settings), request);
  }

  function kpisEmitted(): string[] {
    return kpi.mock.calls.map(([args]) => args.stat);
  }

  describe('switched off', () => {
    it.each([
      ['no loyal_guest', null],
      ['enabled false', { enabled: false }],
    ])('answers disabled with %s, asking no PMS', async (_label, settings) => {
      await expect(lookup(settings)).resolves.toEqual({
        found: false,
        is_loyal: false,
        disabled: true,
      });
      expect(factory.getReservationService).not.toHaveBeenCalled();
    });

    it("answers disabled when the hotel's PMS can't list stays by phone", async () => {
      const noHistory =
        new StubPmsReservationService() as Partial<StubPmsReservationService>;
      delete noHistory.getStayHistoryByPhone;
      pms.set(THE_1850.id, noHistory as StubPmsReservationService);

      await expect(lookup()).resolves.toEqual({
        found: false,
        is_loyal: false,
        disabled: true,
      });
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('stays cannot be counted for this hotel'),
        expect.objectContaining({ hotelId: THE_1850.id }),
      );
    });
  });

  it.each([[undefined], [''], ['anonymous']])(
    'answers not found for the caller number %p, searching nothing',
    async (callerNumber) => {
      await expect(lookup(GROUP_SETTINGS, { callerNumber })).resolves.toEqual({
        found: false,
        is_loyal: false,
      });
      for (const stub of pms.values()) {
        expect(stub.getStayHistoryByPhone).not.toHaveBeenCalled();
      }
      expect(kpisEmitted()).toEqual([KpiStat.GuestLoyaltyLookupNoCallerNumber]);
    },
  );

  describe('counting', () => {
    it('counts the stays at the hotel and every sister hotel, each read with its own PMS service', async () => {
      staysAt(THE_1850, [stay('R1')]);
      staysAt(WINDMOOR, [stay('W1'), stay('W2')]);
      staysAt(MANOR, [stay('M1', { firstName: 'SARAH' })]);

      await expect(lookup()).resolves.toEqual({
        found: true,
        is_loyal: true,
        first_name: 'Sarah',
        stay_count: 4,
        threshold: 3,
      });
      for (const h of GROUP) {
        expect(pms.get(h.id)!.getStayHistoryByPhone).toHaveBeenCalledTimes(1);
        expect(pms.get(h.id)!.getStayHistoryByPhone).toHaveBeenCalledWith(h, {
          phone: CALLER,
          includeCurrentStay: true,
          timeoutMs: TIMEOUT_MS - TIMEOUT_MS / 4,
        });
      }
      expect(kpisEmitted()).toEqual([KpiStat.GuestLoyaltyLookupLoyal]);
    });

    it('searches each sister hotel once, skipping its own id however it is written', async () => {
      await lookup({
        enabled: true,
        sister_hotel_ids: [
          THE_1850.id.toUpperCase(),
          WINDMOOR.id,
          ` ${WINDMOOR.id.toUpperCase()} `,
        ],
      });

      expect(hotels.getHotelById.mock.calls).toEqual([[WINDMOOR.id]]);
      expect(pms.get(THE_1850.id)!.getStayHistoryByPhone).toHaveBeenCalledTimes(
        1,
      );
      expect(pms.get(MANOR.id)!.getStayHistoryByPhone).not.toHaveBeenCalled();
    });

    it('counts only this hotel without sister_hotel_ids', async () => {
      staysAt(THE_1850, [stay('R1')]);
      staysAt(WINDMOOR, [stay('W1'), stay('W2')]);

      await expect(lookup({ enabled: true })).resolves.toMatchObject({
        stay_count: 1,
        is_loyal: false,
      });
      expect(
        pms.get(WINDMOOR.id)!.getStayHistoryByPhone,
      ).not.toHaveBeenCalled();
    });

    it('counts a reservation once however many searches found it, and only as main guest', async () => {
      staysAt(THE_1850, [
        stay('R1'),
        stay('R1'),
        stay('R2', { isMainGuest: false }),
      ]);
      // A reservation id is only unique within one hotel.
      staysAt(WINDMOOR, [stay('R1')]);

      await expect(lookup()).resolves.toMatchObject({
        stay_count: 2,
        is_loyal: false,
      });
    });

    it('is not loyal below the threshold, and gives no first name then', async () => {
      staysAt(THE_1850, [stay('R1'), stay('R2')]);

      await expect(lookup()).resolves.toEqual({
        found: true,
        is_loyal: false,
        first_name: null,
        stay_count: 2,
        threshold: 3,
      });
      expect(kpisEmitted()).toEqual([KpiStat.GuestLoyaltyLookupNotLoyal]);
    });

    it('uses min_stays from the settings', async () => {
      staysAt(THE_1850, [stay('R1'), stay('R2'), stay('R3')]);

      await expect(
        lookup({ ...GROUP_SETTINGS, min_stays: 6 }),
      ).resolves.toMatchObject({ is_loyal: false, threshold: 6 });
    });

    it('answers found false with the threshold when the number has no stays', async () => {
      await expect(lookup()).resolves.toEqual({
        found: false,
        is_loyal: false,
        first_name: null,
        stay_count: 0,
        threshold: 3,
      });
    });

    it('lists checked-out stays only with include_current_stay false', async () => {
      await lookup({ ...GROUP_SETTINGS, include_current_stay: false });

      expect(pms.get(THE_1850.id)!.getStayHistoryByPhone).toHaveBeenCalledWith(
        THE_1850,
        expect.objectContaining({ includeCurrentStay: false }),
      );
    });

    it('gives no first name when the stays are under different first names', async () => {
      staysAt(THE_1850, [stay('R1'), stay('R2', { firstName: 'Tom' })]);
      staysAt(WINDMOOR, [stay('W1')]);

      await expect(lookup()).resolves.toMatchObject({
        is_loyal: true,
        first_name: null,
      });
    });

    it("gives no first name when a stay has no usable name, since it can't vouch for the others", async () => {
      staysAt(THE_1850, [stay('R1'), stay('R2', { firstName: null })]);
      staysAt(WINDMOOR, [stay('W1', { firstName: 'X' })]);

      await expect(lookup()).resolves.toMatchObject({
        is_loyal: true,
        first_name: null,
        stay_count: 3,
      });
    });

    it('counts each stay of a guest profile once, keeping the copy listed with its dates', async () => {
      staysAt(THE_1850, [
        stay('R3'),
        stay('R1', { checkIn: '2025-06-01', checkOut: '2025-06-03' }),
        stay('R2', { checkIn: '2026-08-14', checkOut: '2026-08-16' }),
        stay('R3', { checkIn: '2026-11-15', checkOut: '2026-11-18' }),
      ]);

      await expect(lookup()).resolves.toMatchObject({
        stay_count: 3,
        is_loyal: true,
        first_name: 'Sarah',
      });
    });
  });

  describe('failures', () => {
    it('counts the other hotels when one fails, and keeps that count only briefly', async () => {
      staysAt(THE_1850, [stay('R1'), stay('R2'), stay('R3')]);
      pms
        .get(WINDMOOR.id)!
        .getStayHistoryByPhone.mockRejectedValue(
          new Error(`refused ${CALLER}`),
        );

      await expect(lookup()).resolves.toMatchObject({
        stay_count: 3,
        is_loyal: true,
      });
      now += LOYAL_GUEST_INCOMPLETE_CACHE_TTL_MS - 1;
      await lookup();
      expect(pms.get(THE_1850.id)!.getStayHistoryByPhone).toHaveBeenCalledTimes(
        1,
      );
      now += 2;
      await lookup();
      expect(pms.get(THE_1850.id)!.getStayHistoryByPhone).toHaveBeenCalledTimes(
        2,
      );
      expect(JSON.stringify(warn.mock.calls)).not.toContain('9108918338');
    });

    it("leaves out a hotel that doesn't answer in time", async () => {
      staysAt(THE_1850, [stay('R1')]);
      pms.get(MANOR.id)!.getStayHistoryByPhone.mockImplementation(never);

      await expect(lookup()).resolves.toMatchObject({ stay_count: 1 });
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('not listed in time'),
        expect.objectContaining({ hotelId: MANOR.id }),
      );
    });

    it("asks each PMS to stop before the hotel's time limit, less the time already spent", async () => {
      staysAt(THE_1850, [stay('R1')]);
      hotels.getHotelById.mockImplementation(async (hotelId: string) => {
        now += 30;
        return GROUP.find((h) => h.id === hotelId)!;
      });

      await lookup();
      expect(
        (
          pms.get(MANOR.id)!.getStayHistoryByPhone.mock
            .calls[0][1] as StayHistoryRequest
        ).timeoutMs,
      ).toBe(TIMEOUT_MS - TIMEOUT_MS / 4 - 30);
    });

    it('counts what a slow hotel found by its own deadline instead of leaving it out', async () => {
      staysAt(THE_1850, [stay('R1')]);
      pms
        .get(MANOR.id)!
        .getStayHistoryByPhone.mockImplementation(
          (...args: unknown[]) =>
            new Promise((resolve) =>
              setTimeout(
                () => resolve({ stays: [stay('R2')], complete: false }),
                (args[1] as StayHistoryRequest).timeoutMs,
              ),
            ),
        );

      await expect(lookup()).resolves.toMatchObject({ stay_count: 2 });
      expect(warn).not.toHaveBeenCalledWith(
        expect.stringContaining('not listed in time'),
        expect.objectContaining({ hotelId: MANOR.id }),
      );
    });

    it('keeps a count a PMS said may be short only briefly, so repeat calls do not search again at once', async () => {
      staysAt(THE_1850, [stay('R1')], false);

      await lookup();
      await lookup();
      expect(pms.get(THE_1850.id)!.getStayHistoryByPhone).toHaveBeenCalledTimes(
        1,
      );

      now += LOYAL_GUEST_INCOMPLETE_CACHE_TTL_MS + 1;
      await lookup();
      expect(pms.get(THE_1850.id)!.getStayHistoryByPhone).toHaveBeenCalledTimes(
        2,
      );
      expect(LOYAL_GUEST_INCOMPLETE_CACHE_TTL_MS).toBeLessThan(
        LOYAL_GUEST_CACHE_TTL_MS,
      );
    });

    it('leaves out an unknown sister hotel or one whose PMS cannot list stays', async () => {
      const noHistory =
        new StubPmsReservationService() as Partial<StubPmsReservationService>;
      delete noHistory.getStayHistoryByPhone;
      pms.set(MANOR.id, noHistory as StubPmsReservationService);
      staysAt(THE_1850, [stay('R1')]);

      await expect(
        lookup({
          enabled: true,
          sister_hotel_ids: [MANOR.id, 'a1850000-0000-4000-8000-0000000000ff'],
        }),
      ).resolves.toMatchObject({ found: true, stay_count: 1 });
    });

    it('answers not found, with the failed KPI, when no hotel can be read', async () => {
      for (const stub of pms.values()) {
        stub.getStayHistoryByPhone.mockRejectedValue(new Error('down'));
      }

      await expect(lookup()).resolves.toEqual({
        found: false,
        is_loyal: false,
      });
      expect(kpisEmitted()).toEqual([KpiStat.GuestLoyaltyLookupFailed]);
    });
  });

  describe('cache', () => {
    it('reuses a count for the same number and settings within 10 minutes', async () => {
      staysAt(THE_1850, [stay('R1')]);

      await lookup();
      now += LOYAL_GUEST_CACHE_TTL_MS - 1;
      await lookup(GROUP_SETTINGS, { callerNumber: `+${CALLER}` });
      expect(pms.get(THE_1850.id)!.getStayHistoryByPhone).toHaveBeenCalledTimes(
        1,
      );

      now += 2;
      await lookup();
      expect(pms.get(THE_1850.id)!.getStayHistoryByPhone).toHaveBeenCalledTimes(
        2,
      );
    });

    it('counts again when the sister hotels change', async () => {
      await lookup();
      await lookup({ enabled: true });

      expect(pms.get(THE_1850.id)!.getStayHistoryByPhone).toHaveBeenCalledTimes(
        2,
      );
    });

    it('shares one set of searches between two lookups at the same moment', async () => {
      await Promise.all([lookup(), lookup()]);

      expect(pms.get(THE_1850.id)!.getStayHistoryByPhone).toHaveBeenCalledTimes(
        1,
      );
    });
  });

  describe('last stay', () => {
    beforeEach(() => {
      staysAt(THE_1850, [
        stay('R-OLD', { modifiedAt: '2025-06-03 09:00:00' }),
        stay('R-NOW', { modifiedAt: '2026-11-15 15:00:00' }),
      ]);
      staysAt(WINDMOOR, [
        stay('W-AUG', { modifiedAt: '2026-08-16 11:02:13' }),
        stay('W-2024', { modifiedAt: '2024-02-01 10:00:00' }),
      ]);
      pms
        .get(THE_1850.id)!
        .lookupReservationsById.mockImplementation(async (_h, id) =>
          id === 'R-NOW'
            ? [reservation(THE_1850, String(id), '2026-11-15', '2026-11-18')]
            : [reservation(THE_1850, String(id), '2025-06-01', '2025-06-03')],
        );
      pms
        .get(WINDMOOR.id)!
        .lookupReservationsById.mockImplementation(async (_h, id) => [
          reservation(WINDMOOR, String(id), '2026-08-14', '2026-08-16', {
            room_type: 'Corner King',
            room_name: 'Room 12',
          }),
        ]);
    });

    function lastStayLookup() {
      return lookup(GROUP_SETTINGS, {
        callerNumber: CALLER,
        includeLastStay: true,
      });
    }

    it('gives only the room type of the most recent completed stay at this hotel', async () => {
      await expect(lastStayLookup()).resolves.toEqual({
        found: true,
        is_loyal: true,
        first_name: 'Sarah',
        stay_count: 4,
        threshold: 3,
        last_stay: { room_type: 'King Suite' },
      });
      // Only this hotel's stays are read; a sister hotel's stay is never given.
      expect(pms.get(THE_1850.id)!.lookupReservationsById.mock.calls).toEqual([
        [THE_1850, 'R-NOW'],
        [THE_1850, 'R-OLD'],
      ]);
      expect(
        pms.get(WINDMOOR.id)!.lookupReservationsById,
      ).not.toHaveBeenCalled();
    });

    it('gives a null room type for a room type id', async () => {
      staysAt(WINDMOOR, []);
      pms
        .get(THE_1850.id)!
        .lookupReservationsById.mockImplementation(async (_h, id) => [
          reservation(THE_1850, String(id), '2025-06-01', '2025-06-03', {
            room_type: '683051',
            room_name: null,
          }),
        ]);
      staysAt(THE_1850, [stay('R-OLD')]);

      await expect(lastStayLookup()).resolves.toMatchObject({
        is_loyal: false,
        last_stay: { room_type: null },
      });
    });

    it('picks by check-out date, not by when the PMS last changed a stay, and reads nothing for stays listed with dates', async () => {
      staysAt(THE_1850, [
        // An old stay edited recently.
        stay('R-2024', {
          modifiedAt: '2026-11-10 09:00:00',
          checkIn: '2024-02-01',
          checkOut: '2024-02-03',
          roomTypeName: 'Queen Room',
        }),
        stay('R-SEPT', {
          modifiedAt: '2026-09-05 09:00:00',
          checkIn: '2026-09-01',
          checkOut: '2026-09-04',
          roomTypeName: 'Presidential King',
        }),
        stay('R-NOW', {
          modifiedAt: '2026-11-15 15:00:00',
          checkIn: '2026-11-15',
          checkOut: '2026-11-18',
          roomTypeName: 'Deluxe King',
        }),
      ]);

      await expect(lastStayLookup()).resolves.toMatchObject({
        last_stay: { room_type: 'Presidential King' },
      });
      expect(
        pms.get(THE_1850.id)!.lookupReservationsById,
      ).not.toHaveBeenCalled();
    });

    it('is null when the only completed stays were at a sister hotel', async () => {
      staysAt(THE_1850, [stay('R-NOW', { modifiedAt: '2026-11-15 15:00:00' })]);

      await expect(lastStayLookup()).resolves.toMatchObject({
        last_stay: null,
      });
      expect(
        pms.get(WINDMOOR.id)!.lookupReservationsById,
      ).not.toHaveBeenCalled();
    });

    it('is not given when a stay has no usable first name', async () => {
      staysAt(WINDMOOR, [stay('W-AUG', { firstName: null })]);

      await expect(lastStayLookup()).resolves.toMatchObject({
        first_name: null,
        last_stay: null,
      });
    });

    it('is left out unless asked for, and reads nothing then', async () => {
      const result = await lookup();

      expect(result).not.toHaveProperty('last_stay');
      expect(
        pms.get(WINDMOOR.id)!.lookupReservationsById,
      ).not.toHaveBeenCalled();
    });

    it('is not given when the stays are under different first names (a shared phone)', async () => {
      staysAt(WINDMOOR, [stay('W-AUG', { firstName: 'Tom' })]);

      await expect(lastStayLookup()).resolves.toMatchObject({
        last_stay: null,
      });
      expect(
        pms.get(WINDMOOR.id)!.lookupReservationsById,
      ).not.toHaveBeenCalled();
    });

    it('is null for a caller with no stays, reading nothing', async () => {
      staysAt(THE_1850, []);
      staysAt(WINDMOOR, []);

      await expect(lastStayLookup()).resolves.toMatchObject({
        found: false,
        last_stay: null,
      });
      expect(
        pms.get(THE_1850.id)!.lookupReservationsById,
      ).not.toHaveBeenCalled();
    });

    it('is null when no stay can be read, and the count still comes back', async () => {
      for (const stub of pms.values()) {
        stub.lookupReservationsById.mockRejectedValue(new Error('down'));
      }

      await expect(lastStayLookup()).resolves.toMatchObject({
        stay_count: 4,
        last_stay: null,
      });
    });

    it('is read once and then served with the cached count', async () => {
      await lastStayLookup();
      await lastStayLookup();

      expect(
        pms.get(THE_1850.id)!.lookupReservationsById,
      ).toHaveBeenCalledTimes(2);
      expect(pms.get(WINDMOOR.id)!.getStayHistoryByPhone).toHaveBeenCalledTimes(
        1,
      );
    });

    it("never carries the guest's last name, email, phone, reservation ids, dates, room or hotel, in the answer or the logs", async () => {
      const result = await lastStayLookup();

      const out = JSON.stringify([result, info.mock.calls, warn.mock.calls]);
      for (const secret of [
        'Whitfield',
        'sarah.whitfield@example.com',
        '9108918338',
        'R-OLD',
        'W-AUG',
      ]) {
        expect(out).not.toContain(secret);
      }
      const answer = JSON.stringify(result);
      for (const detail of ['2025-06', '204', 'The 1850 Hotel', 'Windmoor']) {
        expect(answer).not.toContain(detail);
      }
      expect(JSON.stringify(info.mock.calls)).toContain('8338');
    });
  });
});

describe('displayFirstName', () => {
  it.each([
    ['Sarah', 'Sarah'],
    ['SARAH', 'Sarah'],
    ['sarah', 'Sarah'],
    ['Mary Ann', 'Mary'],
    ["O'BRIEN", "O'Brien"],
    ['McKENZIE', 'McKENZIE'],
    ['McKenzie', 'McKenzie'],
    ['  Zoë ', 'Zoë'],
  ])('says %p as %p', (raw, expected) => {
    expect(displayFirstName(raw)).toBe(expected);
  });

  it.each([[null], [''], ['J'], ['Guest123'], ['sarah@example.com'], [42]])(
    'gives no name for %p',
    (raw) => {
      expect(displayFirstName(raw)).toBeNull();
    },
  );
});
