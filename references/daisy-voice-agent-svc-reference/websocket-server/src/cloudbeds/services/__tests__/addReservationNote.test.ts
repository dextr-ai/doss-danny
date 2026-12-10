/* global afterEach, beforeEach, describe, expect, it, jest */
jest.mock('@/services/hotel/hotelService', () => ({
  hotelService: {
    getHotelById: jest.fn(),
  },
}));

const mockGetExternalAuthConfig = jest.fn();
jest.mock('@/services/hotelConfiguration/hotelConfigurationService', () => ({
  hotelConfigurationService: {
    getExternalAuthConfigByHotelId: (...args: unknown[]) =>
      mockGetExternalAuthConfig(...args),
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
import { CloudbedsIntegrationDisabledError } from '@/cloudbeds/errors';
import { CloudbedsReservationService } from '@/cloudbeds/services/reservationService';
import { Hotel } from '@/models/Hotel';
import { encrypt } from '@/utils/encryption';

const HOTEL = {
  id: 'hotel-uuid-1',
  business_id: 'prop-123',
  pms_provider: 'cloudbeds',
  timezone: 'America/Los_Angeles',
} as Hotel;
const CTX = { apiToken: 'cbat_test_token', hotelId: HOTEL.id };

describe('CloudbedsReservationService.addReservationNote', () => {
  let client: CloudbedsClient;
  let service: CloudbedsReservationService;

  beforeEach(() => {
    mockGetExternalAuthConfig.mockResolvedValue({
      apiToken: encrypt('cbat_test_token'),
      disabledAt: null,
    });
    client = new CloudbedsClient();
    service = new CloudbedsReservationService(client);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("adds a note to the hotel's property and returns its id", async () => {
    const post = jest
      .spyOn(client, 'postReservationNote')
      .mockResolvedValue({ reservationNoteID: 'note-9' });

    await expect(
      service.addReservationNote(HOTEL, '6098484913491', 'Danny (AI): hi'),
    ).resolves.toBe('note-9');
    expect(post).toHaveBeenCalledWith(
      {
        propertyID: 'prop-123',
        reservationID: '6098484913491',
        reservationNote: 'Danny (AI): hi',
      },
      CTX,
    );
  });

  it('writes nothing for a hotel whose Cloudbeds integration is disabled', async () => {
    mockGetExternalAuthConfig.mockResolvedValue({
      apiToken: encrypt('cbat_test_token'),
      disabledAt: '2026-11-01T00:00:00Z',
    });
    const post = jest.spyOn(client, 'postReservationNote');

    await expect(
      service.addReservationNote(HOTEL, '1', 'note'),
    ).rejects.toThrow(CloudbedsIntegrationDisabledError);
    expect(post).not.toHaveBeenCalled();
  });
});
