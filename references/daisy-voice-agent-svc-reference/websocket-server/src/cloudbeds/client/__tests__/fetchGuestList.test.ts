/* global afterEach, beforeEach, describe, expect, it, jest */
import {
  fetchGuestList,
  maskGuestListParams,
  summarizeGuestListBody,
} from '@/cloudbeds/client/fetchGuestList';
import {
  CloudbedsAPIError,
  CloudbedsConfigurationError,
} from '@/cloudbeds/errors';
import { CloudbedsGetGuestListQuery } from '@/cloudbeds/types';
import logger from '@/utils/logger';

const QUERY: CloudbedsGetGuestListQuery = {
  propertyIDs: '316912',
  guestPhone: '19108918338',
  status: 'checked_out,checked_in',
  excludeSecondaryGuests: true,
  pageSize: 100,
};
const ROW = {
  reservationID: '7000000000001',
  guestFirstName: 'Sarah',
  guestLastName: 'Whitfield',
  guestEmail: 'sarah.whitfield@example.com',
  isMainGuest: true,
  dateModified: '2026-08-16 11:02:13',
};

describe('fetchGuestList', () => {
  const ctx = { apiToken: 'cbat_test', hotelId: 'hotel-1850' };
  const http = { get: jest.fn() };
  let info: jest.SpyInstance;

  beforeEach(() => {
    http.get.mockReset();
    info = jest.spyOn(logger, 'info').mockImplementation(() => logger);
  });

  afterEach(() => {
    info.mockRestore();
  });

  it('asks for the query with the token and the time limit given', async () => {
    http.get.mockResolvedValue({
      status: 200,
      data: { success: true, data: [ROW] },
    });

    const rows = await fetchGuestList(http, QUERY, ctx, { timeoutMs: 900 });

    expect(http.get).toHaveBeenCalledWith('/getGuestList', {
      params: QUERY,
      headers: { Authorization: 'Bearer cbat_test' },
      timeout: 900,
    });
    expect(rows).toEqual([ROW]);
  });

  it('reads an answer keyed by guest id, whose values may be lists', async () => {
    const second = { ...ROW, reservationID: '7000000000002' };
    const third = { ...ROW, reservationID: '7000000000003' };
    http.get.mockResolvedValue({
      status: 200,
      data: { success: true, data: { g1: ROW, g2: [second, third, null] } },
    });

    const rows = await fetchGuestList(http, QUERY, ctx);

    expect(rows.map((row) => row.reservationID)).toEqual([
      '7000000000001',
      '7000000000002',
      '7000000000003',
    ]);
  });

  it('reads a success without data as no guests', async () => {
    http.get.mockResolvedValue({ status: 200, data: { success: true } });

    await expect(fetchGuestList(http, QUERY, ctx)).resolves.toEqual([]);
  });

  it('throws CloudbedsAPIError when Cloudbeds reports a failure', async () => {
    http.get.mockResolvedValue({
      status: 200,
      data: { success: false, message: 'Access denied for property' },
    });

    await expect(fetchGuestList(http, QUERY, ctx)).rejects.toThrow(
      new CloudbedsAPIError('Access denied for property'),
    );
  });

  it('throws CloudbedsAPIError on an HTTP error', async () => {
    http.get.mockRejectedValue({
      response: { status: 429, data: { success: false, message: 'Slow down' } },
      message: 'Request failed with status code 429',
    });

    await expect(fetchGuestList(http, QUERY, ctx)).rejects.toThrow(
      'Cloudbeds getGuestList failed: Slow down',
    );
  });

  it.each([
    ['no phone filter', { propertyIDs: '316912' }],
    [
      'blank phone filters',
      { propertyIDs: '316912', guestPhone: ' ', guestCellPhone: '' },
    ],
  ])(
    'refuses %s without calling Cloudbeds, which would list every guest',
    async (_label, query) => {
      await expect(fetchGuestList(http, query, ctx)).rejects.toBeInstanceOf(
        CloudbedsConfigurationError,
      );
      expect(http.get).not.toHaveBeenCalled();
    },
  );

  it('logs the phone filter by its last 4 digits only', async () => {
    http.get.mockResolvedValue({
      status: 200,
      data: { success: true, data: [] },
    });

    await fetchGuestList(
      http,
      { ...QUERY, guestCellPhone: '+19108918338' },
      ctx,
    );

    const logged = JSON.stringify(info.mock.calls);
    expect(logged).not.toContain('9108918338');
    expect(logged).toContain('•••8338');
  });
});

describe('maskGuestListParams', () => {
  it('masks both phone filters and keeps the rest', () => {
    expect(
      maskGuestListParams({
        ...QUERY,
        guestCellPhone: '9108918338',
      }),
    ).toEqual({
      ...QUERY,
      guestPhone: '•••8338',
      guestCellPhone: '•••8338',
    });
  });

  it('passes anything that is not an object through', () => {
    expect(maskGuestListParams(undefined)).toBeUndefined();
  });
});

describe('summarizeGuestListBody', () => {
  it('keeps only the counts of a guest list', () => {
    const summary = summarizeGuestListBody({
      success: true,
      count: 1,
      total: 1,
      data: [ROW],
    });

    expect(summary).toEqual({
      success: true,
      count: 1,
      total: 1,
      message: undefined,
    });
    expect(JSON.stringify(summary)).not.toContain('Whitfield');
  });

  it('logs no text body', () => {
    expect(summarizeGuestListBody('Sarah Whitfield')).toBe(
      '[guest list not logged]',
    );
  });
});
