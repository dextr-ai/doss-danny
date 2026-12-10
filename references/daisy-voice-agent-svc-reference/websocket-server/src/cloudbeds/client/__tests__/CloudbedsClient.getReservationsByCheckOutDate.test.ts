/* global beforeEach, describe, expect, it, jest */
const mockGet = jest.fn();

jest.mock('@/utils/httpClient', () => ({
  createHttpClient: jest.fn(() => ({
    get: mockGet,
    post: jest.fn(),
    interceptors: {
      request: { use: jest.fn() },
      response: { use: jest.fn() },
    },
  })),
}));

import { CloudbedsClient } from '@/cloudbeds/client/CloudbedsClient';
import { CloudbedsAPIError } from '@/cloudbeds/errors';

describe('CloudbedsClient.getReservationsByCheckOutDate', () => {
  let client: CloudbedsClient;
  const ctx = { apiToken: 'cbat_test', hotelId: 'hotel-1' };
  const query = {
    propertyID: 'prop-1',
    checkOutFrom: '2026-11-12',
    checkOutTo: '2026-11-12',
    includeGuestsDetails: true,
    pageNumber: 1,
    pageSize: 100,
  };

  beforeEach(() => {
    mockGet.mockReset();
    client = new CloudbedsClient();
  });

  it('asks /getReservations for one page of the departures, and returns it with the total', async () => {
    mockGet.mockResolvedValue({
      data: {
        success: true,
        data: [{ reservationID: 'RES-100', status: 'confirmed' }],
        count: 1,
        total: 1,
      },
    });

    await expect(
      client.getReservationsByCheckOutDate(query, ctx),
    ).resolves.toEqual({
      reservations: [{ reservationID: 'RES-100', status: 'confirmed' }],
      total: 1,
    });
    expect(mockGet).toHaveBeenCalledWith('/getReservations', {
      params: query,
      headers: { Authorization: 'Bearer cbat_test' },
    });
  });

  it('throws CloudbedsAPIError when the data is not a list', async () => {
    mockGet.mockResolvedValue({
      data: { success: true, data: { reservationID: 'RES-100' } },
    });

    await expect(
      client.getReservationsByCheckOutDate(query, ctx),
    ).rejects.toThrow('returned no reservation list');
  });

  it('throws CloudbedsAPIError on an HTTP failure', async () => {
    mockGet.mockRejectedValue({
      response: { status: 429, data: { success: false, message: 'Slow down' } },
      message: 'Request failed',
    });

    await expect(
      client.getReservationsByCheckOutDate(query, ctx),
    ).rejects.toThrow(CloudbedsAPIError);
  });
});
