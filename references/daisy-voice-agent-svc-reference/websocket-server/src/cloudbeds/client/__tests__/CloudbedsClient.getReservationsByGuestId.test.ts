/* global afterEach, beforeEach, describe, expect, it, jest */
const mockInstances: Array<{
  options: Record<string, unknown>;
  get: jest.Mock;
}> = [];

jest.mock('@/utils/httpClient', () => ({
  createHttpClient: jest.fn(
    (_name: string, options: Record<string, unknown>) => {
      const instance = {
        get: jest.fn(),
        post: jest.fn(),
        interceptors: {
          request: { use: jest.fn() },
          response: { use: jest.fn() },
        },
      };
      mockInstances.push({ options, get: instance.get });
      return instance;
    },
  ),
}));

import { CloudbedsClient } from '@/cloudbeds/client/CloudbedsClient';
import { summarizeGuestListBody } from '@/cloudbeds/client/fetchGuestList';
import { CloudbedsAPIError } from '@/cloudbeds/errors';
import * as kpiLogger from '@/utils/kpiLogger';

describe('CloudbedsClient.getReservationsByGuestId', () => {
  const ctx = { apiToken: 'cbat_test', hotelId: 'hotel-1' };
  const query = {
    propertyID: 'prop-1',
    guestID: 'guest-7',
    includeAllRooms: true,
    pageSize: 100,
  };
  let client: CloudbedsClient;
  let guestListGet: jest.Mock;
  let kpi: jest.SpyInstance;

  beforeEach(() => {
    mockInstances.length = 0;
    client = new CloudbedsClient();
    const guestList = mockInstances.find(
      (instance) => instance.options.redactBody === summarizeGuestListBody,
    );
    if (!guestList) throw new Error('no guest-list HTTP instance');
    guestListGet = guestList.get;
    kpi = jest.spyOn(kpiLogger, 'logKpi').mockImplementation(() => undefined);
  });

  afterEach(() => {
    kpi.mockRestore();
  });

  const stats = () => kpi.mock.calls.map(([event]) => event.stat);

  it("asks /getReservations for the profile's stays through the instance whose log keeps only counts, and logs a KPI", async () => {
    guestListGet.mockResolvedValue({
      data: { success: true, data: [{ reservationID: 'RES-1' }], count: 1 },
    });

    await expect(
      client.getReservationsByGuestId(query, ctx, { timeoutMs: 300 }),
    ).resolves.toEqual([{ reservationID: 'RES-1' }]);
    expect(guestListGet).toHaveBeenCalledWith('/getReservations', {
      params: query,
      headers: { Authorization: 'Bearer cbat_test' },
      timeout: 300,
    });
    for (const other of mockInstances) {
      if (other.get !== guestListGet) expect(other.get).not.toHaveBeenCalled();
    }
    expect(stats()).toEqual([
      kpiLogger.KpiStat.CloudbedsApiGetReservationsByGuestId,
    ]);
  });

  it('throws when the data is not a list, so the stay count is marked short', async () => {
    guestListGet.mockResolvedValue({
      data: { success: true, data: { reservationID: 'RES-1' } },
    });

    await expect(client.getReservationsByGuestId(query, ctx)).rejects.toThrow(
      'returned no reservation list',
    );
    expect(stats()).toEqual([
      kpiLogger.KpiStat.CloudbedsApiGetReservationsByGuestIdError,
    ]);
  });

  it('throws CloudbedsAPIError on an HTTP failure and logs the error KPI', async () => {
    guestListGet.mockRejectedValue({
      response: { status: 429, data: { success: false, message: 'Slow down' } },
      message: 'Request failed',
    });

    await expect(client.getReservationsByGuestId(query, ctx)).rejects.toThrow(
      CloudbedsAPIError,
    );
    expect(stats()).toEqual([
      kpiLogger.KpiStat.CloudbedsApiGetReservationsByGuestIdError,
    ]);
  });
});
