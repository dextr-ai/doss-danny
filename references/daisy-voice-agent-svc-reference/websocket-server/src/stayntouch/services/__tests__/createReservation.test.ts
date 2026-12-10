process.env.STAYNTOUCH_BASE_URL = 'https://api.stayntouch.test/connect';

import { Reservation as ReservationDTO } from '@/dtos/Reservation';
import { ReservationStatus } from '@/dtos/enum/ReservationStatus';
import { SessionType } from '@/dtos/enum/SessionType';
import { Hotel } from '@/models/Hotel';
import { CreateReservationParams } from '@/pms/types/IPMSReservationService';
import { HotelService } from '@/services/hotel/hotelService';
import { HotelConfigurationService } from '@/services/hotelConfiguration/hotelConfigurationService';
import { StayntouchReservationService } from '@/stayntouch/services/reservationService';
import { Country, PaymentProvider } from '@/types/enums';
import dayjs from 'dayjs';

const HOTEL_ID = '11111111-1111-1111-1111-111111111111';
const BUSINESS_ID = '1001';

function buildHotel(overrides: Partial<Hotel> = {}): Hotel {
  return {
    id: HOTEL_ID,
    name: 'Test StayNTouch Hotel',
    business_id: BUSINESS_ID,
    pms_provider: 'stayntouch',
    assistant_phone_number: '+15559876543',
    country: Country.US,
    timezone: 'America/New_York',
    telegram_check_in_group_id: 'group-1',
    telegram_alerts_group_id: 'group-2',
    sms_number: '+15559876543',
    internal_phone_number: '+15559876544',
    url: 'https://hotel.test',
    address: '1 Test St',
    image_url: 'https://hotel.test/image.png',
    currency: 'USD',
    payment_provider: PaymentProvider.SHIFT4,
    created_at: new Date(),
    updated_at: new Date(),
    room_types: { results: [] },
    ...overrides,
  } as Hotel;
}

function buildCreateReservationParams(
  overrides: Partial<CreateReservationParams> = {},
): CreateReservationParams {
  const checkIn = dayjs().add(30, 'day').toDate();
  const checkOut = dayjs().add(32, 'day').toDate();

  return {
    reservation: {
      id: 'res-1',
      booking_id: 'BK-RES-1',
      external_id: undefined,
      phone_number: '+15550001111',
      type: SessionType.CALL,
      room_id: 101,
      room_type: 'King Suite',
      business_id: BUSINESS_ID,
      hotel_id: HOTEL_ID,
      pms_provider: 'stayntouch',
      status: ReservationStatus.ACTIVE,
      check_in: checkIn,
      check_out: checkOut,
      num_adults: 2,
      num_children: 0,
      customer: {
        hotel_id: HOTEL_ID,
        first_name: 'John',
        last_name: 'Doe',
        phone_number: '+15550001111',
        email: 'john@test.com',
      },
      hotel: null,
      hotel_configuration: null,
      channel: null,
      payments: null,
      quote: null,
      discount: null,
    } as ReservationDTO,
    customer: {
      id: 'cust-1',
      hotel_id: HOTEL_ID,
      first_name: 'John',
      last_name: 'Doe',
      email: 'john@test.com',
      phone_number: '+15550001111',
      address: {
        city: 'Test City',
        state_or_province: 'TS',
        postal_code: '12345',
        country: 'US',
      },
    },
    quote: {
      id: 'quote-1',
      quote_object: {
        raw_response: {
          rate_id: 1,
          room_type_id: 101,
        },
      },
    },
    discount: null,
    ...overrides,
  } as CreateReservationParams;
}

describe('StayntouchReservationService.createReservation — source_code', () => {
  let service: StayntouchReservationService;
  let createReservationSpy: jest.SpyInstance;
  let getReservationSpy: jest.SpyInstance;
  let checkAvailabilitySpy: jest.SpyInstance;
  let updateGuestSpy: jest.SpyInstance;

  const mockHotelService: Record<string, jest.Mock> = {
    getHotelById: jest.fn(),
    getHotelByAssistantPhoneNumber: jest.fn(),
    getHotelByBusinessId: jest.fn(),
  };

  const mockHotelConfigurationService: Record<string, jest.Mock> = {
    getHotelConfigurationByHotelId: jest.fn(),
  };

  beforeEach(() => {
    service = new StayntouchReservationService(
      HOTEL_ID,
      mockHotelService as unknown as HotelService,
      mockHotelConfigurationService as unknown as HotelConfigurationService,
    );

    mockHotelService.getHotelById.mockResolvedValue(buildHotel());
    mockHotelConfigurationService.getHotelConfigurationByHotelId.mockResolvedValue(
      null,
    );

    createReservationSpy = jest
      .spyOn(service['client'], 'createReservation')
      .mockResolvedValue({ id: 9001 });

    getReservationSpy = jest
      .spyOn(service['client'], 'getReservation')
      .mockResolvedValue({
        id: 9001,
        confirmation_number: 'CONF-9001',
        guests: [
          {
            id: 1,
            first_name: 'John',
            last_name: 'Doe',
            is_primary: true,
          },
        ],
      } as any);

    checkAvailabilitySpy = jest
      .spyOn(service as any, 'checkRoomAvailabilityBeforeReservationCreation')
      .mockResolvedValue(undefined);

    updateGuestSpy = jest
      .spyOn(service['client'], 'updateGuest')
      .mockResolvedValue({} as any);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('sends dextr_pms_source_id as source_code when configured', async () => {
    mockHotelConfigurationService.getHotelConfigurationByHotelId.mockResolvedValue(
      { dextr_pms_source_id: 'AI Voice' },
    );

    await service.createReservation(buildCreateReservationParams());

    expect(createReservationSpy).toHaveBeenCalledWith(
      expect.objectContaining({ source_code: 'AI Voice' }),
    );
  });

  it('omits source_code when dextr_pms_source_id is null', async () => {
    mockHotelConfigurationService.getHotelConfigurationByHotelId.mockResolvedValue(
      { dextr_pms_source_id: null },
    );

    await service.createReservation(buildCreateReservationParams());

    const payload = createReservationSpy.mock.calls[0][0];
    expect(payload).not.toHaveProperty('source_code');
  });

  it('omits source_code when hotel configuration is not found', async () => {
    mockHotelConfigurationService.getHotelConfigurationByHotelId.mockResolvedValue(
      null,
    );

    await service.createReservation(buildCreateReservationParams());

    const payload = createReservationSpy.mock.calls[0][0];
    expect(payload).not.toHaveProperty('source_code');
  });
});
