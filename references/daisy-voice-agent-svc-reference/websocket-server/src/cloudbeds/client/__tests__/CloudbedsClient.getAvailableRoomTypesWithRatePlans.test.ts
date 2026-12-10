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

describe('CloudbedsClient.getAvailableRoomTypesWithRatePlans', () => {
  let client: CloudbedsClient;
  const ctx = { apiToken: 'cbat_test', hotelId: 'hotel-1' };
  const query = {
    propertyIDs: '320454',
    startDate: '2026-12-14',
    endDate: '2026-12-16',
    adults: 2,
    children: 0,
  };

  beforeEach(() => {
    mockGet.mockReset();
    client = new CloudbedsClient();
  });

  it('asks for detailed rates and keeps one row per room type per plan', async () => {
    mockGet.mockResolvedValue({
      data: {
        success: true,
        data: [
          {
            propertyID: '320454',
            propertyRooms: [
              {
                roomTypeID: '674377',
                roomTypeName: 'Deluxe Queen',
                maxGuests: '2',
                roomsAvailable: '7',
                roomRate: 318,
                roomRateID: '3074692',
                ratePlanNamePublic: 'default',
                roomRateDetailed: [
                  { date: '2026-12-14', rate: '159' },
                  { date: '2026-12-15', rate: 159 },
                ],
              },
              {
                roomTypeID: '674377',
                roomTypeName: 'Deluxe Queen',
                maxGuests: '2',
                roomsAvailable: '7',
                roomRate: 270.3,
                roomRateID: '3074700',
                ratePlanNamePublic: 'Weekday Savings',
                derivedType: 'percentage',
                roomRateDetailed: [
                  { date: '2026-12-14', rate: 135.15 },
                  { date: '2026-12-15', rate: 135.15 },
                ],
              },
            ],
          },
        ],
      },
    });

    const result = await client.getAvailableRoomTypesWithRatePlans(query, ctx);

    expect(mockGet).toHaveBeenCalledWith('/getAvailableRoomTypes', {
      params: { ...query, detailedRates: 'true' },
      headers: { Authorization: 'Bearer cbat_test' },
    });
    expect(result).toEqual([
      expect.objectContaining({
        propertyID: '320454',
        roomTypeID: '674377',
        roomsAvailable: 7,
        maxGuests: 2,
        roomRateID: '3074692',
        ratePlanNamePublic: 'default',
        roomRateDetailed: [
          { date: '2026-12-14', rate: 159 },
          { date: '2026-12-15', rate: 159 },
        ],
      }),
      expect.objectContaining({
        roomTypeID: '674377',
        roomsAvailable: 7,
        roomRateID: '3074700',
        ratePlanNamePublic: 'Weekday Savings',
        derivedType: 'percentage',
        roomRateDetailed: [
          { date: '2026-12-14', rate: 135.15 },
          { date: '2026-12-15', rate: 135.15 },
        ],
      }),
    ]);
  });

  it('drops rows without a roomRateID and tolerates missing nightly rates', async () => {
    mockGet.mockResolvedValue({
      data: {
        success: true,
        data: [
          {
            propertyID: '320454',
            propertyRooms: [
              {
                roomTypeID: '674377',
                roomTypeName: 'Deluxe Queen',
                roomsAvailable: '2',
                ratePlanNamePublic: 'default',
              },
              {
                roomTypeID: '674378',
                roomTypeName: 'Deluxe King',
                roomsAvailable: 1,
                roomRateID: 555,
                ratePlanNamePublic: 'default',
                roomRateDetailed: null,
              },
            ],
          },
          { propertyID: 'other' },
        ],
      },
    });

    const result = await client.getAvailableRoomTypesWithRatePlans(query, ctx);

    expect(result).toEqual([
      expect.objectContaining({
        roomTypeID: '674378',
        roomRateID: '555',
        roomRateDetailed: [],
      }),
    ]);
  });

  it('reads an already-flat payload too', async () => {
    mockGet.mockResolvedValue({
      data: {
        success: true,
        data: [
          {
            propertyID: '320454',
            roomTypeID: '674377',
            roomTypeName: 'Deluxe Queen',
            roomsAvailable: '3',
            roomRateID: '3074700',
            ratePlanNamePublic: 'Weekday Savings',
            roomRateDetailed: [{ date: '2026-12-14', rate: '135.15' }],
          },
        ],
      },
    });

    const result = await client.getAvailableRoomTypesWithRatePlans(
      query,
      ctx,
      'APP10',
    );

    expect(mockGet).toHaveBeenCalledWith('/getAvailableRoomTypes', {
      params: { ...query, detailedRates: 'true', promoCode: 'APP10' },
      headers: { Authorization: 'Bearer cbat_test' },
    });
    expect(result).toEqual([
      expect.objectContaining({
        propertyID: '320454',
        roomTypeID: '674377',
        roomsAvailable: 3,
        roomRateID: '3074700',
        ratePlanNamePublic: 'Weekday Savings',
        roomRateDetailed: [{ date: '2026-12-14', rate: 135.15 }],
        promoCode: 'APP10',
      }),
    ]);
  });

  it('throws CloudbedsAPIError when the API returns success: false', async () => {
    mockGet.mockResolvedValue({
      data: { success: false, message: 'Invalid property' },
    });

    await expect(
      client.getAvailableRoomTypesWithRatePlans(query, ctx),
    ).rejects.toThrow(CloudbedsAPIError);
  });
});
