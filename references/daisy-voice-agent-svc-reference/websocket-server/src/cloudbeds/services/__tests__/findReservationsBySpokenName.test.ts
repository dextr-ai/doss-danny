/* global afterEach, beforeEach, describe, expect, it, jest */
jest.mock('@/services/hotel/hotelService', () => ({
  hotelService: {
    getHotelById: jest.fn(),
    getHotelWithConfigurationsAndChannels: jest.fn(),
  },
}));

jest.mock('@/services/hotelConfiguration/hotelConfigurationService', () => ({
  hotelConfigurationService: {
    getExternalAuthConfigByHotelId: jest.fn().mockResolvedValue({
      apiToken: jest
        .requireActual('@/utils/encryption')
        .encrypt('cbat_test_token'),
      disabledAt: null,
    }),
  },
}));

jest.mock('@/utils/httpClient', () => ({
  createHttpClient: jest.fn(() => ({
    get: jest.fn(),
    post: jest.fn(),
    interceptors: {
      request: { use: jest.fn() },
      response: { use: jest.fn() },
    },
  })),
}));

import { CloudbedsClient } from '@/cloudbeds/client/CloudbedsClient';
import { CloudbedsAPIError } from '@/cloudbeds/errors';
import { CloudbedsReservationService } from '@/cloudbeds/services/reservationService';
import { CloudbedsGetReservationResponseData } from '@/cloudbeds/types';
import { Hotel } from '@/models/Hotel';
import { hotelService } from '@/services/hotel/hotelService';

const HOTEL = {
  id: 'hotel-uuid-1',
  business_id: 'prop-123',
  pms_provider: 'cloudbeds',
  timezone: 'America/New_York',
  assistant_phone_number: '+15551234567',
} as Hotel;

function stay(
  reservationID: string,
  first: string,
  last: string,
  overrides: Partial<CloudbedsGetReservationResponseData> = {},
): CloudbedsGetReservationResponseData {
  return {
    reservationID,
    propertyID: 'prop-123',
    status: 'confirmed',
    startDate: '2026-11-10',
    endDate: '2026-11-12',
    guestName: `${first} ${last}`,
    guestList: {
      [`g-${reservationID}`]: {
        guestID: `g-${reservationID}`,
        guestFirstName: first,
        guestLastName: last,
        isMainGuest: true,
      },
    },
    ...overrides,
  };
}

describe('CloudbedsReservationService.findReservationsBySpokenName', () => {
  let service: CloudbedsReservationService;
  let getPage: jest.SpyInstance;

  beforeEach(() => {
    const client = new CloudbedsClient();
    service = new CloudbedsReservationService(client);
    getPage = jest.spyOn(client, 'getReservationsByCheckOutDate');
    (
      hotelService.getHotelWithConfigurationsAndChannels as jest.Mock
    ).mockResolvedValue({ configuration: null });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("lists that day's departures with guest details and finds the guest by the name heard", async () => {
    getPage.mockResolvedValue({
      reservations: [
        stay('1001', 'Alan', 'Turing'),
        stay('1002', 'Priya', 'Ambalia'),
      ],
      total: 2,
    });

    const result = await service.findReservationsBySpokenName(HOTEL, {
      guestName: 'Balia',
      checkOutDate: '2026-11-12',
    });

    expect(getPage).toHaveBeenCalledTimes(1);
    expect(getPage).toHaveBeenCalledWith(
      {
        propertyID: 'prop-123',
        checkOutFrom: '2026-11-12',
        checkOutTo: '2026-11-12',
        includeGuestsDetails: true,
        pageNumber: 1,
        pageSize: 100,
      },
      expect.objectContaining({ apiToken: 'cbat_test_token' }),
    );
    expect(result).toMatchObject({
      status: 'found',
      exactName: false,
      byCallerId: false,
      candidates: 2,
    });
    if (result.status !== 'found') throw new Error('not found');
    expect(result.reservations.map((r) => r.external_id)).toEqual(['1002']);
  });

  it('answers several, with first names only, for two similar names that day', async () => {
    getPage.mockResolvedValue({
      reservations: [
        stay('1001', 'John', 'Smith'),
        stay('1002', 'Mary', 'Smyth'),
      ],
      total: 2,
    });

    await expect(
      service.findReservationsBySpokenName(HOTEL, {
        guestName: 'Smith',
        checkOutDate: '2026-11-12',
      }),
    ).resolves.toEqual({
      status: 'several',
      firstNames: ['John', 'Mary'],
      candidates: 2,
    });
  });

  it('never finds a cancelled stay', async () => {
    getPage.mockResolvedValue({
      reservations: [stay('1002', 'Priya', 'Ambalia', { status: 'canceled' })],
      total: 1,
    });

    await expect(
      service.findReservationsBySpokenName(HOTEL, {
        guestName: 'Ambalia',
        checkOutDate: '2026-11-12',
      }),
    ).resolves.toEqual({ status: 'none', candidates: 1 });
  });

  it('reads every page of a busy day', async () => {
    const fullPage = Array.from({ length: 100 }, (_, index) =>
      stay(`2${index}`, 'Guest', `Number${index}`),
    );
    getPage
      .mockResolvedValueOnce({ reservations: fullPage, total: 101 })
      .mockResolvedValueOnce({
        reservations: [stay('3000', 'Lan', 'Nguyen')],
        total: 101,
      });

    const result = await service.findReservationsBySpokenName(HOTEL, {
      guestName: 'Win',
      checkOutDate: '2026-11-12',
    });

    expect(getPage).toHaveBeenCalledTimes(2);
    expect(getPage.mock.calls[1][0]).toMatchObject({ pageNumber: 2 });
    expect(result).toMatchObject({ status: 'found', candidates: 101 });
  });

  it('looks for an id ending among stays leaving from yesterday to a year ahead, in the hotel timezone', async () => {
    jest.useFakeTimers({
      now: new Date('2026-11-10T03:00:00Z'), // Nov 9, 10 PM in New York
      doNotFake: [
        'setTimeout',
        'clearTimeout',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'nextTick',
        'queueMicrotask',
      ],
    });
    getPage.mockResolvedValue({
      reservations: [
        stay('7981590936973', 'Priya', 'Ambalia', { endDate: '2027-01-04' }),
      ],
      total: 1,
    });

    const result = await service.findReservationsBySpokenName(HOTEL, {
      guestName: 'Balia',
      reservationIdLastFour: '6973',
    });

    expect(getPage.mock.calls[0][0]).toMatchObject({
      checkOutFrom: '2026-11-08',
      checkOutTo: '2027-11-09',
    });
    expect(result.status).toBe('found');
  });

  it('answers failed when Cloudbeds refuses, so the exact search can answer', async () => {
    getPage.mockRejectedValue(new CloudbedsAPIError('Slow down', 429));

    await expect(
      service.findReservationsBySpokenName(HOTEL, {
        guestName: 'Ambalia',
        checkOutDate: '2026-11-12',
      }),
    ).resolves.toEqual({ status: 'failed' });
  });

  it('answers failed when Cloudbeds is too slow', async () => {
    getPage.mockReturnValue(new Promise(() => undefined));

    await expect(
      service.findReservationsBySpokenName(
        HOTEL,
        { guestName: 'Ambalia', checkOutDate: '2026-11-12' },
        20,
      ),
    ).resolves.toEqual({ status: 'failed' });
  });

  it('asks Cloudbeds nothing without a check-out date or id ending', async () => {
    await expect(
      service.findReservationsBySpokenName(HOTEL, { guestName: 'Ambalia' }),
    ).resolves.toEqual({ status: 'none', candidates: 0 });
    expect(getPage).not.toHaveBeenCalled();
  });
});
