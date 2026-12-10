process.env.STAYNTOUCH_BASE_URL = 'https://api.stayntouch.test/connect';

const mockGet = jest.fn();

jest.mock('@/utils/httpClient', () => ({
  createHttpClient: jest.fn(() => ({
    get: mockGet,
    interceptors: {
      request: { use: jest.fn() },
      response: { use: jest.fn() },
    },
  })),
}));

jest.mock('@/stayntouch/services/tokenService', () => ({
  stayntouchTokenService: {
    getActiveToken: jest.fn().mockResolvedValue('test-token'),
  },
}));

import { StayntouchClient } from '@/stayntouch/client/StayntouchClient';

describe('StayntouchClient.getReservationExternalReferences', () => {
  let client: StayntouchClient;

  beforeEach(() => {
    mockGet.mockReset();
    client = new StayntouchClient('22222222-2222-2222-2222-222222222222');
  });

  it('requests the external references endpoint with the StayNTouch hotel id', async () => {
    const data = { id: 10412039, hotel_id: 547, external_references: [] };
    mockGet.mockResolvedValue({ data });

    const result = await client.getReservationExternalReferences(
      '10412039',
      547,
    );

    expect(mockGet).toHaveBeenCalledWith(
      '/reservations/10412039/external_references',
      { params: { hotel_id: 547 } },
    );
    expect(result).toBe(data);
  });

  it('rethrows API errors', async () => {
    mockGet.mockRejectedValue(new Error('boom'));

    await expect(
      client.getReservationExternalReferences('1', 547),
    ).rejects.toThrow('boom');
  });
});
