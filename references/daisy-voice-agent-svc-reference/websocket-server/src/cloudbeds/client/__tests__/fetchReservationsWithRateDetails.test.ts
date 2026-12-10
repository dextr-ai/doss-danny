/* global beforeEach, describe, expect, it, jest */
import { fetchReservationsWithRateDetails } from '@/cloudbeds/client/fetchReservationsWithRateDetails';
import { CloudbedsAPIError } from '@/cloudbeds/errors';

describe('fetchReservationsWithRateDetails', () => {
  const ctx = { apiToken: 'cbat_test', hotelId: 'hotel-1' };
  const http = { get: jest.fn() };

  beforeEach(() => {
    http.get.mockReset();
  });

  it('asks for every listed reservation in one call', async () => {
    const rows = [
      { reservationID: '7000000000001', total: 474.54, rooms: [] },
      { reservationID: '7000000000002', total: 238, rooms: [] },
    ];
    http.get.mockResolvedValue({
      status: 200,
      data: { success: true, data: rows },
    });

    const result = await fetchReservationsWithRateDetails(
      http,
      { propertyID: 'prop-1', reservationID: '7000000000001,7000000000002' },
      ctx,
    );

    expect(http.get).toHaveBeenCalledTimes(1);
    expect(http.get).toHaveBeenCalledWith('/getReservationsWithRateDetails', {
      params: {
        propertyID: 'prop-1',
        reservationID: '7000000000001,7000000000002',
      },
      headers: { Authorization: 'Bearer cbat_test' },
    });
    expect(result).toEqual(rows);
  });

  it('throws CloudbedsAPIError when Cloudbeds reports a failure or sends no list', async () => {
    http.get.mockResolvedValueOnce({
      status: 200,
      data: { success: false, message: 'Invalid property' },
    });
    await expect(
      fetchReservationsWithRateDetails(
        http,
        { propertyID: 'bad-prop', reservationID: '1' },
        ctx,
      ),
    ).rejects.toThrow(new CloudbedsAPIError('Invalid property'));

    http.get.mockResolvedValueOnce({
      status: 200,
      data: { success: true, data: {} },
    });
    await expect(
      fetchReservationsWithRateDetails(
        http,
        { propertyID: 'prop-1', reservationID: '1' },
        ctx,
      ),
    ).rejects.toThrow('returned no reservation list');
  });

  it('throws CloudbedsAPIError on an HTTP error or a network failure', async () => {
    http.get.mockRejectedValueOnce({
      response: { status: 401, data: { success: false, message: 'Bad token' } },
      message: 'Request failed with status code 401',
    });
    await expect(
      fetchReservationsWithRateDetails(
        http,
        { propertyID: 'prop-1', reservationID: '1' },
        ctx,
      ),
    ).rejects.toThrow(
      'Cloudbeds getReservationsWithRateDetails failed: Bad token',
    );

    http.get.mockRejectedValueOnce(new Error('socket hang up'));
    await expect(
      fetchReservationsWithRateDetails(
        http,
        { propertyID: 'prop-1', reservationID: '1' },
        ctx,
      ),
    ).rejects.toThrow(CloudbedsAPIError);
  });
});
