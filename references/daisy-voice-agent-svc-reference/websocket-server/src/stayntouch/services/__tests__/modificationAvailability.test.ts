process.env.STAYNTOUCH_BASE_URL = 'https://api.stayntouch.test/connect';

import { HotelService } from '@/services/hotel/hotelService';
import { HotelConfigurationService } from '@/services/hotelConfiguration/hotelConfigurationService';
import { StayntouchReservationService } from '@/stayntouch/services/reservationService';
import { AvailabilityResponse } from '@/stayntouch/types/AvailabilityResponse';

const HOTEL_ID = '11111111-1111-1111-1111-111111111111';
const ROOM_TYPE_ID = 2394;
const BUSINESS_ID = '263';
const RATE_ID = 9294;

function buildAvailabilityResponse(
  overrides: {
    roomTypeId?: number;
    availability?: number;
    rateId?: number;
  } = {},
): AvailabilityResponse {
  const {
    roomTypeId = ROOM_TYPE_ID,
    availability = 2,
    rateId = RATE_ID,
  } = overrides;
  return {
    results: [
      {
        rate_id: rateId,
        rate_code: 'RACK',
        deposit_rule_info: {},
        cancel_rule_info: {},
        room_types: [
          { id: roomTypeId, name: 'QSTE Suite', availability, adr: 489.41 },
        ],
      },
    ],
    total_count: 1,
  };
}

type PrivateMethod = (
  businessId: string | number,
  roomTypeId: number,
  checkIn: string,
  checkOut: string,
  adults: number,
  children: number,
  rateId?: number,
) => Promise<boolean>;

describe('StayntouchReservationService._isRoomAvailableForModification', () => {
  let service: StayntouchReservationService;
  let isRoomAvailable: PrivateMethod;
  let getAvailabilitySpy: jest.SpyInstance;

  beforeEach(() => {
    const mockHotelService = {
      getHotelByAssistantPhoneNumber: jest.fn(),
    };
    const mockHotelConfigurationService = {
      getHotelConfigurationByHotelId: jest.fn(),
    };

    service = new StayntouchReservationService(
      HOTEL_ID,
      mockHotelService as unknown as HotelService,
      mockHotelConfigurationService as unknown as HotelConfigurationService,
    );

    isRoomAvailable = (service as any)._isRoomAvailableForModification.bind(
      service,
    );

    getAvailabilitySpy = jest
      .spyOn(service['client'], 'getAvailability')
      .mockResolvedValue({ results: [], total_count: 0 });
  });

  afterEach(() => {
    getAvailabilitySpy.mockRestore();
  });

  it('returns true when room type is available', async () => {
    getAvailabilitySpy.mockResolvedValue(buildAvailabilityResponse());

    const result = await isRoomAvailable(
      BUSINESS_ID,
      ROOM_TYPE_ID,
      '2026-11-26',
      '2026-11-27',
      1,
      2,
    );

    expect(result).toBe(true);
    expect(getAvailabilitySpy).toHaveBeenCalledWith(BUSINESS_ID, {
      from_date: '2026-11-26',
      to_date: '2026-11-27',
      adults: 1,
      children: 2,
    });
  });

  it('returns false when availability response is empty (inventory closed)', async () => {
    getAvailabilitySpy.mockResolvedValue({ results: [], total_count: 0 });

    const result = await isRoomAvailable(
      BUSINESS_ID,
      ROOM_TYPE_ID,
      '2026-11-26',
      '2026-11-27',
      1,
      2,
    );

    expect(result).toBe(false);
  });

  it('returns false when room type has zero availability', async () => {
    getAvailabilitySpy.mockResolvedValue(
      buildAvailabilityResponse({ availability: 0 }),
    );

    const result = await isRoomAvailable(
      BUSINESS_ID,
      ROOM_TYPE_ID,
      '2026-11-26',
      '2026-11-27',
      1,
      2,
    );

    expect(result).toBe(false);
  });

  it('returns false when the specific room type is not in the response', async () => {
    getAvailabilitySpy.mockResolvedValue(
      buildAvailabilityResponse({ roomTypeId: 9999 }),
    );

    const result = await isRoomAvailable(
      BUSINESS_ID,
      ROOM_TYPE_ID,
      '2026-11-26',
      '2026-11-27',
      1,
      2,
    );

    expect(result).toBe(false);
  });

  it('returns true (fails open) when the availability API throws', async () => {
    getAvailabilitySpy.mockRejectedValue(new Error('Network error'));

    const result = await isRoomAvailable(
      BUSINESS_ID,
      ROOM_TYPE_ID,
      '2026-11-26',
      '2026-11-27',
      1,
      2,
    );

    expect(result).toBe(true);
  });

  it('finds room type across multiple rate results', async () => {
    getAvailabilitySpy.mockResolvedValue({
      results: [
        {
          rate_id: 1111,
          rate_code: 'CORP',
          deposit_rule_info: {},
          cancel_rule_info: {},
          room_types: [
            { id: 9999, name: 'Other Room', availability: 3, adr: 200 },
          ],
        },
        {
          rate_id: RATE_ID,
          rate_code: 'RACK',
          deposit_rule_info: {},
          cancel_rule_info: {},
          room_types: [
            {
              id: ROOM_TYPE_ID,
              name: 'QSTE Suite',
              availability: 1,
              adr: 489.41,
            },
          ],
        },
      ],
      total_count: 2,
    });

    const result = await isRoomAvailable(
      BUSINESS_ID,
      ROOM_TYPE_ID,
      '2026-11-26',
      '2026-11-27',
      1,
      2,
    );

    expect(result).toBe(true);
  });

  describe('rate-specific availability', () => {
    it('returns true when the specific rate has availability', async () => {
      getAvailabilitySpy.mockResolvedValue(buildAvailabilityResponse());

      const result = await isRoomAvailable(
        BUSINESS_ID,
        ROOM_TYPE_ID,
        '2026-11-26',
        '2026-11-27',
        1,
        2,
        RATE_ID,
      );

      expect(result).toBe(true);
    });

    it('returns false when room is available under a different rate but not the requested one', async () => {
      getAvailabilitySpy.mockResolvedValue({
        results: [
          {
            rate_id: RATE_ID,
            rate_code: 'RACK',
            deposit_rule_info: {},
            cancel_rule_info: {},
            room_types: [
              {
                id: ROOM_TYPE_ID,
                name: 'QSTE Suite',
                availability: 0,
                adr: 489.41,
              },
            ],
          },
          {
            rate_id: 5555,
            rate_code: 'CORP',
            deposit_rule_info: {},
            cancel_rule_info: {},
            room_types: [
              {
                id: ROOM_TYPE_ID,
                name: 'QSTE Suite',
                availability: 3,
                adr: 350,
              },
            ],
          },
        ],
        total_count: 2,
      });

      const result = await isRoomAvailable(
        BUSINESS_ID,
        ROOM_TYPE_ID,
        '2026-11-26',
        '2026-11-27',
        1,
        2,
        RATE_ID,
      );

      expect(result).toBe(false);
    });

    it('falls back to any-rate check when requested rate is not in response', async () => {
      getAvailabilitySpy.mockResolvedValue(
        buildAvailabilityResponse({ rateId: 7777 }),
      );

      const result = await isRoomAvailable(
        BUSINESS_ID,
        ROOM_TYPE_ID,
        '2026-11-26',
        '2026-11-27',
        1,
        2,
        RATE_ID,
      );

      expect(result).toBe(true);
    });
  });
});
