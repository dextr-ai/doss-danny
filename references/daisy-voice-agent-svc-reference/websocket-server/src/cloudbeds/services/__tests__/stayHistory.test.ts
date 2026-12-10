/* global afterEach, beforeEach, describe, expect, it, jest, setTimeout */
import { CloudbedsAPIError } from '@/cloudbeds/errors';
import {
  guestPhoneLookupVariants,
  MAX_PROFILES_PER_HOTEL,
  readCloudbedsStayHistory,
  StayHistoryDeadlineError,
} from '@/cloudbeds/services/stayHistory';
import {
  CloudbedsGetGuestListQuery,
  CloudbedsGetReservationResponseData,
  CloudbedsGetReservationsByGuestIdQuery,
  CloudbedsGuestListEntry,
} from '@/cloudbeds/types';
import { Hotel } from '@/models/Hotel';
import { StayHistoryRequest } from '@/pms/types/IPMSReservationService';
import { PmsProvider } from '@/types/enums';
import { createKeyedConcurrencyLimiter } from '@/utils/keyedConcurrencyLimiter';
import logger from '@/utils/logger';

const CALLER = '19108918338';
const HOTEL = {
  id: 'hotel-1850',
  business_id: '316912',
  pms_provider: PmsProvider.CLOUDBEDS,
} as unknown as Hotel;
const REQUEST: StayHistoryRequest = {
  phone: CALLER,
  includeCurrentStay: true,
  timeoutMs: 500,
};

function stay(
  reservationID: string,
  overrides: Partial<CloudbedsGuestListEntry> & Record<string, unknown> = {},
): CloudbedsGuestListEntry {
  return {
    reservationID,
    guestFirstName: 'Sarah',
    guestLastName: 'Whitfield',
    guestEmail: 'sarah.whitfield@example.com',
    isMainGuest: true,
    dateModified: '2026-10-01 10:00:00',
    ...overrides,
  } as CloudbedsGuestListEntry;
}

function profileReservation(
  reservationID: string,
  overrides: Partial<CloudbedsGetReservationResponseData> = {},
): CloudbedsGetReservationResponseData {
  return {
    reservationID,
    guestID: 'G1',
    status: 'checked_out',
    dateModified: '2026-08-16 11:02:13',
    startDate: '2026-08-14',
    endDate: '2026-08-16',
    rooms: [{ roomTypeName: 'Corner King' }],
    ...overrides,
  };
}

describe('guestPhoneLookupVariants', () => {
  it.each([
    ['19108918338'],
    ['+19108918338'],
    ['9108918338'],
    ['+1 (910) 891-8338'],
    ['910-891-8338'],
  ])('gives the four stored US forms for %s, most common first', (phone) => {
    expect(guestPhoneLookupVariants(phone)).toEqual([
      '+19108918338',
      '9108918338',
      '910-891-8338',
      '19108918338',
    ]);
  });

  it('gives +digits and digits for a number outside North America', () => {
    expect(guestPhoneLookupVariants('447700900123')).toEqual([
      '+447700900123',
      '447700900123',
    ]);
  });

  it.each([[undefined], [''], ['anonymous'], ['12345'], ['1234567890123456']])(
    'gives nothing for %p',
    (phone) => {
      expect(guestPhoneLookupVariants(phone)).toEqual([]);
    },
  );
});

describe('readCloudbedsStayHistory', () => {
  const deps = {
    resolveCredentials: jest.fn(),
    getGuestList: jest.fn(),
    getReservationsByGuestId: jest.fn(),
    limiter: createKeyedConcurrencyLimiter(3),
    now: () => 1_000,
  };
  let warn: jest.SpyInstance;

  beforeEach(() => {
    deps.resolveCredentials.mockReset().mockResolvedValue({
      propertyID: '316912',
      apiToken: 'cbat_1850_key',
      hotelId: HOTEL.id,
    });
    deps.getGuestList.mockReset().mockResolvedValue([]);
    deps.getReservationsByGuestId.mockReset().mockResolvedValue([]);
    deps.limiter = createKeyedConcurrencyLimiter(3);
    deps.now = () => 1_000;
    warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);
  });

  afterEach(() => {
    warn.mockRestore();
  });

  async function listedIds(
    request: Partial<StayHistoryRequest> = {},
  ): Promise<string[]> {
    const { stays } = await readCloudbedsStayHistory(deps, HOTEL, {
      ...REQUEST,
      ...request,
    });
    return [...new Set(stays.map((s) => s.reservationId))];
  }

  it("searches the hotel's own property once per stored form of the number, as the guest's phone, main guests only", async () => {
    await listedIds();

    const queries = deps.getGuestList.mock.calls.map(
      ([query]: [CloudbedsGetGuestListQuery]) => query,
    );
    expect(queries).toHaveLength(4);
    for (const query of queries) {
      expect(query).toMatchObject({
        propertyIDs: '316912',
        excludeSecondaryGuests: true,
        pageSize: 100,
      });
      expect(query.guestCellPhone).toBeUndefined();
    }
    expect(queries.map((query) => query.guestPhone)).toEqual([
      '+19108918338',
      '9108918338',
      '910-891-8338',
      '19108918338',
    ]);
    expect(deps.getGuestList).toHaveBeenCalledWith(
      expect.anything(),
      { apiToken: 'cbat_1850_key', hotelId: HOTEL.id },
      { timeoutMs: 500 },
    );
    expect(deps.getReservationsByGuestId).not.toHaveBeenCalled();
  });

  it('never has more requests in flight per API key than the limiter allows', async () => {
    deps.limiter = createKeyedConcurrencyLimiter(2);
    let inFlight = 0;
    let most = 0;
    deps.getGuestList.mockImplementation(async () => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return [];
    });

    await Promise.all([
      readCloudbedsStayHistory(deps, HOTEL, REQUEST),
      readCloudbedsStayHistory(
        deps,
        { ...HOTEL, id: 'hotel-haven' } as Hotel,
        REQUEST,
      ),
    ]);

    expect(deps.getGuestList).toHaveBeenCalledTimes(8);
    expect(most).toBe(2);
  });

  describe('one deadline for the whole hotel', () => {
    let clock: number;

    beforeEach(() => {
      clock = 1_000;
      deps.now = () => clock;
      deps.limiter = createKeyedConcurrencyLimiter(1);
    });

    it('gives a request that waited for a slot only the time left', async () => {
      deps.getGuestList.mockImplementation(async () => {
        clock += 100;
        return [];
      });

      await readCloudbedsStayHistory(deps, HOTEL, REQUEST);

      expect(
        deps.getGuestList.mock.calls.map(([, , options]) => options),
      ).toEqual([
        { timeoutMs: 500 },
        { timeoutMs: 400 },
        { timeoutMs: 300 },
        { timeoutMs: 200 },
      ]);
    });

    it('never sends a request still waiting when the time is up, and says the list may be short', async () => {
      deps.getGuestList.mockImplementation(async () => {
        clock += 600;
        return [stay('RES-1')];
      });

      const history = await readCloudbedsStayHistory(deps, HOTEL, REQUEST);

      expect(deps.getGuestList).toHaveBeenCalledTimes(1);
      expect(deps.getReservationsByGuestId).not.toHaveBeenCalled();
      expect(history.complete).toBe(false);
      expect(history.stays.map((s) => s.reservationId)).toEqual(['RES-1']);
    });

    it('throws when the time is up before any search could start', async () => {
      deps.resolveCredentials.mockImplementation(async () => {
        clock += 600;
        return {
          propertyID: '316912',
          apiToken: 'cbat_1850_key',
          hotelId: HOTEL.id,
        };
      });

      await expect(
        readCloudbedsStayHistory(deps, HOTEL, REQUEST),
      ).rejects.toBeInstanceOf(StayHistoryDeadlineError);
      expect(deps.getGuestList).not.toHaveBeenCalled();
    });
  });

  it('lists only checked-out and checked-in stays when Cloudbeds sends a status', async () => {
    deps.getGuestList.mockResolvedValue([
      stay('R1', { status: 'checked_out' }),
      stay('R2', { status: 'CHECKED_IN' }),
      stay('R3', { status: 'canceled' }),
      stay('R4', { status: 'no_show' }),
      stay('R5', { status: 'confirmed' }),
      stay('R6', { status: 'not_confirmed' }),
      stay('R7', { status: 'in_progress' }),
    ]);

    await expect(listedIds()).resolves.toEqual(['R1', 'R2']);
    await expect(listedIds({ includeCurrentStay: false })).resolves.toEqual([
      'R1',
    ]);
    expect(
      deps.getGuestList.mock.calls.map(
        ([query]: [CloudbedsGetGuestListQuery]) => query.status,
      ),
    ).toEqual([
      ...Array(4).fill('checked_out,checked_in'),
      ...Array(4).fill('checked_out'),
    ]);
  });

  it('lists a row without a status, since Cloudbeds was asked for counted statuses only', async () => {
    deps.getGuestList.mockResolvedValue([
      stay('R1', { status: undefined }),
      stay('R2'),
    ]);

    await expect(listedIds()).resolves.toEqual(['R1', 'R2']);
  });

  it('drops anonymized guests and rows without a reservation id, and marks secondary guests', async () => {
    deps.getGuestList.mockResolvedValue([
      stay('R1'),
      stay('R2', { isAnonymized: true }),
      stay('R3', { isMainGuest: false }),
      stay('', {}),
      { guestFirstName: 'Sarah' } as CloudbedsGuestListEntry,
    ]);

    const { stays } = await readCloudbedsStayHistory(deps, HOTEL, REQUEST);

    expect([
      ...new Set(stays.map((s) => `${s.reservationId}:${s.isMainGuest}`)),
    ]).toEqual(['R1:true', 'R3:false']);
  });

  it('gives numeric reservation ids as text', async () => {
    deps.getGuestList.mockResolvedValue([
      stay('x', { reservationID: 7981590936973 }),
      stay(' 7981590936973 '),
    ]);

    await expect(listedIds()).resolves.toEqual(['7981590936973']);
  });

  it('gives each stay as a PMS-neutral record, without the last name or email', async () => {
    deps.getGuestList.mockResolvedValue([
      stay('R1', { guestFirstName: 'SARAH' }),
    ]);

    const { stays, complete } = await readCloudbedsStayHistory(
      deps,
      HOTEL,
      REQUEST,
    );

    expect(complete).toBe(true);
    expect(stays[0]).toEqual({
      reservationId: 'R1',
      firstName: 'SARAH',
      isMainGuest: true,
      modifiedAt: '2026-10-01 10:00:00',
    });
  });

  describe('a guest profile holding several stays', () => {
    beforeEach(() => {
      // The guest list gives one row per profile: its latest reservation only.
      deps.getGuestList.mockImplementation(
        async (query: CloudbedsGetGuestListQuery) =>
          query.guestPhone === '+19108918338'
            ? [
                stay('R3', {
                  guestID: 'G1',
                  guestFirstName: 'Sarah',
                  status: 'checked_in',
                }),
              ]
            : [],
      );
      deps.getReservationsByGuestId.mockResolvedValue([
        profileReservation('R1', {
          startDate: '2025-06-01',
          endDate: '2025-06-03',
          rooms: [{ roomTypeName: 'King Suite' }],
        }),
        profileReservation('R2'),
        profileReservation('R3', {
          status: 'checked_in',
          startDate: '2026-11-15',
          endDate: '2026-11-18',
        }),
        profileReservation('R4', { status: 'canceled' }),
        // An additional guest on someone else's reservation.
        profileReservation('R5', { guestID: 'G9' }),
      ]);
    });

    it('lists every stay of the profile, with its dates and room type, as main guest only', async () => {
      const { stays, complete } = await readCloudbedsStayHistory(
        deps,
        HOTEL,
        REQUEST,
      );

      expect(complete).toBe(true);
      expect([...new Set(stays.map((s) => s.reservationId))].sort()).toEqual([
        'R1',
        'R2',
        'R3',
      ]);
      expect(stays).toContainEqual({
        reservationId: 'R1',
        firstName: 'Sarah',
        isMainGuest: true,
        modifiedAt: '2026-08-16 11:02:13',
        checkIn: '2025-06-01',
        checkOut: '2025-06-03',
        roomTypeName: 'King Suite',
      });
      expect(deps.getReservationsByGuestId).toHaveBeenCalledTimes(1);
      expect(deps.getReservationsByGuestId).toHaveBeenCalledWith(
        {
          propertyID: '316912',
          guestID: 'G1',
          includeAllRooms: true,
          pageSize: 100,
        } satisfies CloudbedsGetReservationsByGuestIdQuery,
        { apiToken: 'cbat_1850_key', hotelId: HOTEL.id },
        { timeoutMs: 500 },
      );
    });

    it('leaves out the checked-in stay with include_current_stay false', async () => {
      await expect(
        listedIds({ includeCurrentStay: false }),
      ).resolves.not.toContain('R3');
    });

    it('still counts the guest-list stays when the profile list fails, and says the list may be short', async () => {
      deps.getReservationsByGuestId.mockRejectedValue(
        new CloudbedsAPIError('429 Too Many Requests', 429),
      );

      await expect(
        readCloudbedsStayHistory(deps, HOTEL, REQUEST),
      ).resolves.toMatchObject({
        stays: [{ reservationId: 'R3' }],
        complete: false,
      });
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('the count may be short'),
        expect.objectContaining({ failedProfiles: 1, profiles: 1 }),
      );
    });
  });

  it(`lists at most ${MAX_PROFILES_PER_HOTEL} profiles, and says the list may be short beyond that`, async () => {
    deps.getGuestList.mockResolvedValue(
      Array.from({ length: MAX_PROFILES_PER_HOTEL + 2 }, (_, i) =>
        stay(`R${i}`, { guestID: `G${i}` }),
      ),
    );

    const { complete } = await readCloudbedsStayHistory(deps, HOTEL, REQUEST);

    expect(deps.getReservationsByGuestId).toHaveBeenCalledTimes(
      MAX_PROFILES_PER_HOTEL,
    );
    expect(complete).toBe(false);
  });

  it('lists what the searches that worked found when some fail, and says the list may be short', async () => {
    deps.getGuestList.mockImplementation(
      async (query: CloudbedsGetGuestListQuery) => {
        if (
          query.guestPhone === '910-891-8338' ||
          query.guestPhone === CALLER
        ) {
          throw new CloudbedsAPIError(`429 for ${CALLER}`, 429);
        }
        return query.guestPhone === '+19108918338' ? [stay('R1')] : [];
      },
    );

    await expect(
      readCloudbedsStayHistory(deps, HOTEL, REQUEST),
    ).resolves.toMatchObject({
      stays: [{ reservationId: 'R1' }],
      complete: false,
    });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('the count may be short'),
      expect.objectContaining({
        hotelId: HOTEL.id,
        failedSearches: 2,
        searches: 4,
        error: '429 for [digits]',
      }),
    );
  });

  it('throws when every search fails', async () => {
    const refused = new CloudbedsAPIError('Access denied', 403);
    deps.getGuestList.mockRejectedValue(refused);

    await expect(readCloudbedsStayHistory(deps, HOTEL, REQUEST)).rejects.toBe(
      refused,
    );
  });

  it('throws when the hotel has no Cloudbeds credentials', async () => {
    deps.resolveCredentials.mockRejectedValue(new Error('no credentials'));

    await expect(
      readCloudbedsStayHistory(deps, HOTEL, REQUEST),
    ).rejects.toThrow('no credentials');
    expect(deps.getGuestList).not.toHaveBeenCalled();
  });

  it('asks Cloudbeds nothing for something that is not a phone number', async () => {
    await expect(
      readCloudbedsStayHistory(deps, HOTEL, { ...REQUEST, phone: 'anonymous' }),
    ).resolves.toEqual({ stays: [], complete: true });
    expect(deps.resolveCredentials).not.toHaveBeenCalled();
    expect(deps.getGuestList).not.toHaveBeenCalled();
  });
});
