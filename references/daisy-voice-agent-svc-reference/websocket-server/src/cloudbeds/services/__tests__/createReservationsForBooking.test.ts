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
import { CloudbedsReservationService } from '@/cloudbeds/services/reservationService';
import { Customer } from '@/dtos/Customer';
import { ReservationStatus } from '@/dtos/enum/ReservationStatus';
import { Quote } from '@/dtos/Quote';
import { Reservation as ReservationDTO } from '@/dtos/Reservation';
import { Hotel } from '@/models/Hotel';
import { hotelService } from '@/services/hotel/hotelService';
import { hotelConfigurationService } from '@/services/hotelConfiguration/hotelConfigurationService';
import { Country, PaymentProvider } from '@/types/enums';
import { encrypt } from '@/utils/encryption';

function buildHotel(): Hotel {
  return {
    id: 'hotel-uuid-1',
    name: 'Test Hotel',
    business_id: 'prop-123',
    pms_provider: 'cloudbeds',
    assistant_phone_number: '+15551234567',
    country: Country.US,
    timezone: 'America/New_York',
    telegram_check_in_group_id: 'group-1',
    telegram_alerts_group_id: 'group-2',
    sms_number: '+15551234567',
    internal_phone_number: '+15551234568',
    url: 'https://hotel.test',
    address: '1 Test St',
    image_url: 'https://hotel.test/image.png',
    currency: '$',
    payment_provider: PaymentProvider.CLOUDBEDS_SDK,
    created_at: new Date(),
    updated_at: new Date(),
  };
}

const customer = {
  id: 'cust-uuid-1',
  hotel_id: 'hotel-uuid-1',
  phone_number: '+15551234567',
  first_name: 'Jane',
  last_name: 'Doe',
  email: 'jane@example.com',
  address: { postal_code: '10001', country: 'US' },
} as Customer;

function buildRoom(overrides: Partial<ReservationDTO> = {}): ReservationDTO {
  return {
    id: 'res-uuid-1',
    booking_id: 'BK98765',
    hotel_id: 'hotel-uuid-1',
    business_id: 'prop-123',
    pms_provider: 'cloudbeds',
    room_id: 674377,
    room_type: 'Deluxe Queen',
    status: ReservationStatus.INACTIVE,
    check_in: new Date('2026-10-20'),
    check_out: new Date('2026-10-22'),
    num_adults: 2,
    num_children: 0,
    phone_number: '+15551234567',
    customer,
    quote: { total_amount: 200 } as Quote,
    ...overrides,
  } as ReservationDTO;
}

describe('CloudbedsReservationService.createReservationsForBooking (processCloudbedsSubReservation)', () => {
  let service: CloudbedsReservationService;
  let client: CloudbedsClient;
  let postReservationSpy: jest.SpyInstance;
  let getRoomsSpy: jest.SpyInstance;

  beforeEach(() => {
    client = new CloudbedsClient();
    service = new CloudbedsReservationService(client);
    postReservationSpy = jest.spyOn(client, 'postReservation');
    getRoomsSpy = jest.spyOn(client, 'getRooms').mockResolvedValue([
      {
        propertyID: 'prop-123',
        rooms: [
          {
            roomID: 'V1',
            roomName: 'Virtual',
            roomTypeID: '674377',
            roomTypeName: 'Deluxe Queen',
            isVirtual: true,
          },
          {
            roomID: 'Q1',
            roomName: '101',
            roomTypeID: '674377',
            roomTypeName: 'Deluxe Queen',
          },
          {
            roomID: 'Q2',
            roomName: '102',
            roomTypeID: '674377',
            roomTypeName: 'Deluxe Queen',
            roomBlocked: true,
          },
          {
            roomID: 'Q3',
            roomName: '103',
            roomTypeID: '674377',
            roomTypeName: 'Deluxe Queen',
          },
          {
            roomID: 'Q4',
            roomName: '104',
            roomTypeID: '674377',
            roomTypeName: 'Deluxe Queen',
          },
          {
            roomID: 'K1',
            roomName: '201',
            roomTypeID: '555',
            roomTypeName: 'King',
          },
        ],
      },
    ]);

    (hotelService.getHotelById as jest.Mock).mockResolvedValue(buildHotel());
    (
      hotelConfigurationService.getHotelConfigurationByHotelId as jest.Mock
    ).mockResolvedValue(null);
    (
      hotelConfigurationService.getExternalAuthConfigByHotelId as jest.Mock
    ).mockResolvedValue({
      apiToken: encrypt('cbat_test_token'),
      disabledAt: null,
    });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('books same-type rooms with different guests on their own free physical roomID, and other rooms without one', async () => {
    postReservationSpy.mockResolvedValue({
      reservationID: 'CB-1',
      unassigned: [
        { subReservationID: 'CB-1', roomTypeID: '674377' },
        { subReservationID: 'CB-1-1', roomTypeID: '674377' },
        { subReservationID: 'CB-1-2', roomTypeID: '555' },
      ],
    });

    await service.createReservationsForBooking([
      buildRoom({ id: 'r1', booking_id: 'BK98765_1', num_adults: 2 }),
      buildRoom({ id: 'r2', booking_id: 'BK98765_2', num_adults: 1 }),
      buildRoom({
        id: 'r3',
        booking_id: 'BK98765_3',
        room_id: 555,
        num_adults: 3,
        num_children: 1,
      }),
    ]);

    expect(getRoomsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        roomTypeID: '674377',
        startDate: '2026-10-20',
        endDate: '2026-10-22',
      }),
      expect.anything(),
    );
    expect(postReservationSpy).toHaveBeenCalledTimes(1);
    const payload = postReservationSpy.mock.calls[0][0];
    // Virtual (V1) and blocked (Q2) rooms are skipped.
    expect(payload.rooms).toEqual([
      { roomTypeID: '674377', quantity: 1, roomID: 'Q1' },
      { roomTypeID: '674377', quantity: 1, roomID: 'Q3' },
      { roomTypeID: '555', quantity: 1 },
    ]);
    expect(payload.adults).toEqual([
      { roomTypeID: '674377', quantity: 2, roomID: 'Q1' },
      { roomTypeID: '674377', quantity: 1, roomID: 'Q3' },
      { roomTypeID: '555', quantity: 3 },
    ]);
    expect(payload.children).toEqual([
      { roomTypeID: '674377', quantity: 0, roomID: 'Q1' },
      { roomTypeID: '674377', quantity: 0, roomID: 'Q3' },
      { roomTypeID: '555', quantity: 1 },
    ]);
    expect(payload.thirdPartyIdentifier).toBe('BK98765');
  });

  it('books same-type rooms with the same guests as one entry with a quantity, without roomIDs or getRooms', async () => {
    postReservationSpy.mockResolvedValue({
      reservationID: 'CB-1',
      unassigned: [
        { subReservationID: 'CB-1', roomTypeID: '555' },
        { subReservationID: 'CB-1-2', roomTypeID: '555' },
      ],
    });

    const result = await service.createReservationsForBooking([
      buildRoom({ id: 'r1', booking_id: 'BK98765_1', room_id: 555 }),
      buildRoom({ id: 'r2', booking_id: 'BK98765_2', room_id: 555 }),
    ]);

    // Only one free 555 room (K1) exists in getRooms, which doesn't matter here.
    expect(getRoomsSpy).not.toHaveBeenCalled();
    const payload = postReservationSpy.mock.calls[0][0];
    expect(payload.rooms).toEqual([{ roomTypeID: '555', quantity: 2 }]);
    expect(payload.adults).toEqual([{ roomTypeID: '555', quantity: 2 }]);
    expect(payload.children).toEqual([{ roomTypeID: '555', quantity: 0 }]);
    expect(result.sub_reservations).toEqual([
      { booking_id: 'BK98765_1', sub_reservation_id: 'CB-1' },
      { booking_id: 'BK98765_2', sub_reservation_id: 'CB-1-2' },
    ]);
  });

  it('books different room types as one entry each, without roomIDs or getRooms', async () => {
    postReservationSpy.mockResolvedValue({
      reservationID: 'CB-1',
      unassigned: [
        { subReservationID: 'CB-1', roomTypeID: '674377' },
        { subReservationID: 'CB-1-2', roomTypeID: '555' },
      ],
    });

    await service.createReservationsForBooking([
      buildRoom({ id: 'r1', booking_id: 'BK98765_1' }),
      buildRoom({
        id: 'r2',
        booking_id: 'BK98765_2',
        room_id: 555,
        num_adults: 1,
      }),
    ]);

    expect(getRoomsSpy).not.toHaveBeenCalled();
    const payload = postReservationSpy.mock.calls[0][0];
    expect(payload.rooms).toEqual([
      { roomTypeID: '674377', quantity: 1 },
      { roomTypeID: '555', quantity: 1 },
    ]);
    expect(payload.adults).toEqual([
      { roomTypeID: '674377', quantity: 2 },
      { roomTypeID: '555', quantity: 1 },
    ]);
  });

  it('mixes a shared entry for same-guest rooms with roomID entries for a type whose guests differ', async () => {
    postReservationSpy.mockResolvedValue({
      reservationID: 'CB-1',
      unassigned: [
        { subReservationID: 'CB-1', roomTypeID: '674377' },
        { subReservationID: 'CB-1-2', roomTypeID: '674377' },
        { subReservationID: 'CB-1-3', roomTypeID: '555' },
        { subReservationID: 'CB-1-4', roomTypeID: '555' },
      ],
    });

    const result = await service.createReservationsForBooking([
      buildRoom({ id: 'r1', booking_id: 'BK98765_1', num_adults: 2 }),
      buildRoom({ id: 'r2', booking_id: 'BK98765_2', num_adults: 1 }),
      buildRoom({ id: 'r3', booking_id: 'BK98765_3', room_id: 555 }),
      buildRoom({ id: 'r4', booking_id: 'BK98765_4', room_id: 555 }),
    ]);

    expect(getRoomsSpy).toHaveBeenCalledWith(
      expect.objectContaining({ roomTypeID: '674377' }),
      expect.anything(),
    );
    const payload = postReservationSpy.mock.calls[0][0];
    expect(payload.rooms).toEqual([
      { roomTypeID: '674377', quantity: 1, roomID: 'Q1' },
      { roomTypeID: '674377', quantity: 1, roomID: 'Q3' },
      { roomTypeID: '555', quantity: 2 },
    ]);
    expect(payload.adults).toEqual([
      { roomTypeID: '674377', quantity: 2, roomID: 'Q1' },
      { roomTypeID: '674377', quantity: 1, roomID: 'Q3' },
      { roomTypeID: '555', quantity: 2 },
    ]);
    expect(result.sub_reservations.map((s) => s.booking_id)).toEqual([
      'BK98765_1',
      'BK98765_2',
      'BK98765_3',
      'BK98765_4',
    ]);
    expect(
      new Set(result.sub_reservations.map((s) => s.sub_reservation_id)).size,
    ).toBe(4);
  });

  it('reads the rooms from getReservation when the response lists fewer than were sent', async () => {
    postReservationSpy.mockResolvedValue({
      reservationID: 'CB-1',
      unassigned: [],
    });
    jest.spyOn(client, 'getReservation').mockResolvedValue({
      assigned: [
        { subReservationID: 'CB-1-1', roomTypeID: '674377', roomID: 'Q3' },
        { subReservationID: 'CB-1', roomTypeID: '674377', roomID: 'Q1' },
      ],
    } as never);

    // Different guests, so each room is booked on its own roomID (Q1, Q3).
    const result = await service.createReservationsForBooking([
      buildRoom({ id: 'r1', booking_id: 'BK98765_1' }),
      buildRoom({ id: 'r2', booking_id: 'BK98765_2', num_adults: 1 }),
    ]);

    expect(result.sub_reservations).toEqual([
      { booking_id: 'BK98765_1', sub_reservation_id: 'CB-1' },
      { booking_id: 'BK98765_2', sub_reservation_id: 'CB-1-1' },
    ]);
  });

  it('cancels the reservation and rethrows when the getReservation fallback fails', async () => {
    postReservationSpy.mockResolvedValue({
      reservationID: 'CB-1',
      unassigned: [],
    });
    jest
      .spyOn(client, 'getReservation')
      .mockRejectedValue(new Error('Cloudbeds timeout'));
    const putReservationSpy = jest
      .spyOn(client, 'putReservation')
      .mockResolvedValue({} as never);

    await expect(
      service.createReservationsForBooking([
        buildRoom({ id: 'r1', booking_id: 'BK98765_1' }),
        buildRoom({ id: 'r2', booking_id: 'BK98765_2' }),
      ]),
    ).rejects.toThrow('Cloudbeds timeout');
    expect(putReservationSpy).toHaveBeenCalledWith(
      expect.objectContaining({ reservationID: 'CB-1', status: 'canceled' }),
      expect.anything(),
    );
  });

  it('keeps the original error when the cancel also fails', async () => {
    postReservationSpy.mockResolvedValue({
      reservationID: 'CB-1',
      unassigned: [],
    });
    jest
      .spyOn(client, 'getReservation')
      .mockRejectedValue(new Error('Cloudbeds timeout'));
    jest
      .spyOn(client, 'putReservation')
      .mockRejectedValue(new Error('cancel failed'));

    await expect(
      service.createReservationsForBooking([
        buildRoom({ id: 'r1', booking_id: 'BK98765_1' }),
        buildRoom({ id: 'r2', booking_id: 'BK98765_2' }),
      ]),
    ).rejects.toThrow('Cloudbeds timeout');
  });

  it('refuses the booking when a room type needing roomIDs has too few free rooms', async () => {
    await expect(
      service.createReservationsForBooking([
        buildRoom({ id: 'r1', booking_id: 'BK98765_1', room_id: 555 }),
        buildRoom({
          id: 'r2',
          booking_id: 'BK98765_2',
          room_id: 555,
          num_adults: 1,
        }),
      ]),
    ).rejects.toThrow('no free physical room of type 555');
    expect(postReservationSpy).not.toHaveBeenCalled();
  });

  it('cancels the reservation and fails when Cloudbeds creates fewer rooms than were sent', async () => {
    postReservationSpy.mockResolvedValue({
      reservationID: 'CB-1',
      unassigned: [{ subReservationID: 'CB-1', roomTypeID: '674377' }],
    });
    jest.spyOn(client, 'getReservation').mockResolvedValue({
      unassigned: [{ subReservationID: 'CB-1', roomTypeID: '674377' }],
    } as never);
    const putReservationSpy = jest
      .spyOn(client, 'putReservation')
      .mockResolvedValue({} as never);

    await expect(
      service.createReservationsForBooking([
        buildRoom({ id: 'r1', booking_id: 'BK98765_1' }),
        buildRoom({ id: 'r2', booking_id: 'BK98765_2' }),
        buildRoom({ id: 'r3', booking_id: 'BK98765_3' }),
      ]),
    ).rejects.toThrow('Cloudbeds created 1 of 3 rooms');
    expect(putReservationSpy).toHaveBeenCalledWith(
      expect.objectContaining({ reservationID: 'CB-1', status: 'canceled' }),
      expect.anything(),
    );
  });

  it('matches subReservationIDs to rooms by room type even when Cloudbeds returns them out of order', async () => {
    postReservationSpy.mockResolvedValue({
      reservationID: 'CB-1',
      unassigned: [
        { subReservationID: 'CB-1', roomTypeID: '555' },
        { subReservationID: 'CB-1-1', roomTypeID: '674377' },
      ],
    });

    const result = await service.createReservationsForBooking([
      buildRoom({ id: 'r1', booking_id: 'BK98765' }),
      buildRoom({ id: 'r2', booking_id: 'BK98765_1', room_id: 555 }),
    ]);

    expect(result).toEqual({
      reservation_id: 'CB-1',
      sub_reservations: [
        { booking_id: 'BK98765', sub_reservation_id: 'CB-1-1' },
        { booking_id: 'BK98765_1', sub_reservation_id: 'CB-1' },
      ],
    });
  });

  it('refuses rooms with different stay dates without calling Cloudbeds', async () => {
    await expect(
      service.createReservationsForBooking([
        buildRoom({ id: 'r1', booking_id: 'BK98765' }),
        buildRoom({
          id: 'r2',
          booking_id: 'BK98765_1',
          check_out: new Date('2026-10-23'),
        }),
      ]),
    ).rejects.toThrow('different stay dates');
    expect(postReservationSpy).not.toHaveBeenCalled();
  });
});
