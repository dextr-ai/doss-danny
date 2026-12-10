jest.mock('@/services/hotel/hotelService', () => ({
  hotelService: {
    getHotelById: jest.fn(),
  },
}));

jest.mock('@/services/hotelConfiguration/hotelConfigurationService', () => ({
  hotelConfigurationService: {
    getHotelConfigurationByHotelId: jest.fn(),
    getExternalAuthConfigByHotelId: jest.fn(),
  },
}));

jest.mock('@/utils/httpClient', () => ({
  createHttpClient: jest.fn(() => ({
    get: jest.fn(),
    post: jest.fn(),
    put: jest.fn(),
    interceptors: {
      request: { use: jest.fn() },
      response: { use: jest.fn() },
    },
  })),
}));

import { CloudbedsClient } from '@/cloudbeds/client/CloudbedsClient';
import { CloudbedsRoomUnavailableError } from '@/cloudbeds/errors';
import { CloudbedsReservationService } from '@/cloudbeds/services/reservationService';
import {
  CloudbedsRoomType,
  CloudbedsRoomTypeRatePlan,
} from '@/cloudbeds/types/RoomTypesResponse';
import { unitsByRoomType } from '@/cloudbeds/utils/unitsByRoomType';
import { ReservationStatus } from '@/dtos/enum/ReservationStatus';
import { Reservation as ReservationDTO } from '@/dtos/Reservation';
import { Hotel } from '@/models/Hotel';
import { hotelConfigurationService } from '@/services/hotelConfiguration/hotelConfigurationService';
import { Country, PaymentProvider } from '@/types/enums';
import { encrypt } from '@/utils/encryption';

const SKAGEN = '77471000662212';
const FREYA = '60070070092023';

function buildHotel(): Hotel {
  return {
    id: 'hotel-uuid-1',
    name: 'Test Hotel',
    business_id: 'prop-123',
    pms_provider: 'cloudbeds',
    assistant_phone_number: '+15551234567',
    country: Country.US,
    timezone: 'America/Los_Angeles',
    telegram_check_in_group_id: 'group-1',
    telegram_alerts_group_id: 'group-2',
    sms_number: '+15551234567',
    internal_phone_number: '+15551234568',
    url: 'https://hotel.test',
    address: '1 Test St',
    image_url: 'https://hotel.test/image.png',
    currency: '$',
    payment_provider: PaymentProvider.NOT_APPLICABLE,
    created_at: new Date(),
    updated_at: new Date(),
  };
}

function buildReservation(roomId: string): ReservationDTO {
  return {
    id: `res-${roomId}`,
    booking_id: 'BK12345',
    hotel_id: 'hotel-uuid-1',
    business_id: 'prop-123',
    pms_provider: 'cloudbeds',
    room_id: Number(roomId),
    status: ReservationStatus.INACTIVE,
    check_in: '2099-12-26',
    check_out: '2099-12-27',
    num_adults: 2,
    num_children: 0,
    phone_number: '+15551234567',
    hotel: buildHotel(),
  } as unknown as ReservationDTO;
}

function planRow(
  roomTypeID: string,
  ratePlanNamePublic: string,
  roomsAvailable: number,
): CloudbedsRoomTypeRatePlan {
  return {
    roomTypeID,
    roomsAvailable,
    roomRateID: `${roomTypeID}-${ratePlanNamePublic}`,
    ratePlanNamePublic,
    roomRateDetailed: [{ date: '2099-12-26', rate: 429.3 }],
  } as unknown as CloudbedsRoomTypeRatePlan;
}

function baseRow(
  roomTypeID: string,
  roomsAvailable: number,
): CloudbedsRoomType {
  return { roomTypeID, roomsAvailable } as CloudbedsRoomType;
}

describe('CloudbedsReservationService.validateRoomAvailability', () => {
  let client: CloudbedsClient;
  let service: CloudbedsReservationService;
  let ratePlansSpy: jest.SpyInstance;
  let roomTypesSpy: jest.SpyInstance;

  beforeEach(() => {
    client = new CloudbedsClient();
    service = new CloudbedsReservationService(client);
    ratePlansSpy = jest.spyOn(client, 'getAvailableRoomTypesWithRatePlans');
    roomTypesSpy = jest.spyOn(client, 'getRoomTypes');
    (
      hotelConfigurationService.getHotelConfigurationByHotelId as jest.Mock
    ).mockResolvedValue({ rate_code_config: { public_rate_plans: true } });
    (
      hotelConfigurationService.getExternalAuthConfigByHotelId as jest.Mock
    ).mockResolvedValue({
      apiToken: encrypt('cbat_test_token'),
      disabledAt: null,
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('books a 1-night stay a public plan sells when the base plan needs 2 nights', async () => {
    roomTypesSpy.mockResolvedValue([baseRow(SKAGEN, 0), baseRow(FREYA, 0)]);
    ratePlansSpy.mockResolvedValue([
      planRow(SKAGEN, 'Book Direct', 3),
      planRow(SKAGEN, 'Cyber November Deal: Save 30% at the Marlo Solvang', 3),
    ]);

    await expect(
      service.validateRoomAvailability([buildReservation(SKAGEN)]),
    ).resolves.toBeUndefined();
    expect(ratePlansSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        startDate: '2099-12-26',
        endDate: '2099-12-27',
        adults: 2,
      }),
      expect.objectContaining({ hotelId: 'hotel-uuid-1' }),
    );
  });

  it('still books a room the base plan sells that no public plan lists (a promo-only quote)', async () => {
    roomTypesSpy.mockResolvedValue([baseRow(FREYA, 1)]);
    ratePlansSpy.mockResolvedValue([planRow(SKAGEN, 'Book Direct', 3)]);

    await expect(
      service.validateRoomAvailability([buildReservation(FREYA)]),
    ).resolves.toBeUndefined();
  });

  it("counts a room type's units once, not once per rate plan row", async () => {
    roomTypesSpy.mockResolvedValue([baseRow(FREYA, 1)]);
    ratePlansSpy.mockResolvedValue([
      planRow(FREYA, 'Book Direct', 1),
      planRow(FREYA, 'Cyber November Deal: Save 30% at the Marlo Solvang', 1),
    ]);

    await expect(
      service.validateRoomAvailability([
        buildReservation(FREYA),
        buildReservation(FREYA),
      ]),
    ).rejects.toThrow(`Room type ${FREYA} is no longer available`);
  });

  it('keeps the base plan check when the rate plan lookup fails', async () => {
    roomTypesSpy.mockResolvedValue([baseRow(SKAGEN, 2)]);
    ratePlansSpy.mockRejectedValue(new Error('Cloudbeds timeout'));

    await expect(
      service.validateRoomAvailability([buildReservation(SKAGEN)]),
    ).resolves.toBeUndefined();
  });

  it('refuses a room type no plan sells for the dates', async () => {
    roomTypesSpy.mockResolvedValue([baseRow(FREYA, 0)]);
    ratePlansSpy.mockResolvedValue([planRow(SKAGEN, 'Book Direct', 3)]);

    await expect(
      service.validateRoomAvailability([buildReservation(FREYA)]),
    ).rejects.toBeInstanceOf(CloudbedsRoomUnavailableError);
  });

  it('keeps the base plan check alone for a hotel without public rate plans', async () => {
    (
      hotelConfigurationService.getHotelConfigurationByHotelId as jest.Mock
    ).mockResolvedValue({ rate_code_config: null });
    roomTypesSpy.mockResolvedValue([baseRow(SKAGEN, 0)]);
    ratePlansSpy.mockResolvedValue([planRow(SKAGEN, 'Book Direct', 3)]);

    await expect(
      service.validateRoomAvailability([buildReservation(SKAGEN)]),
    ).rejects.toThrow(`Room type ${SKAGEN} is no longer available`);
    expect(ratePlansSpy).not.toHaveBeenCalled();
  });

  it("doesn't count a plan the hotel's settings leave out", async () => {
    (
      hotelConfigurationService.getHotelConfigurationByHotelId as jest.Mock
    ).mockResolvedValue({
      rate_code_config: {
        public_rate_plans: true,
        include_rate_plans: ['Book Direct'],
      },
    });
    roomTypesSpy.mockResolvedValue([baseRow(SKAGEN, 0)]);
    ratePlansSpy.mockResolvedValue([
      planRow(SKAGEN, 'Wine Country Trail Ride', 3),
    ]);

    await expect(
      service.validateRoomAvailability([buildReservation(SKAGEN)]),
    ).rejects.toThrow(`Room type ${SKAGEN} is no longer available`);
  });

  it('refuses when Cloudbeds returns nothing at all', async () => {
    roomTypesSpy.mockResolvedValue([]);
    ratePlansSpy.mockResolvedValue([]);

    await expect(
      service.validateRoomAvailability([buildReservation(SKAGEN)]),
    ).rejects.toThrow(
      'The selected room(s) are no longer available for the requested dates',
    );
  });
});

describe('unitsByRoomType', () => {
  it('takes the most any row shows for a room type, never the sum', () => {
    const units = unitsByRoomType([
      baseRow(SKAGEN, 0),
      planRow(SKAGEN, 'Book Direct', 3),
      planRow(SKAGEN, 'Cyber November Deal: Save 30% at the Marlo Solvang', 3),
      baseRow(FREYA, 1),
    ]);

    expect(units.get(SKAGEN)).toBe(3);
    expect(units.get(FREYA)).toBe(1);
  });
});
