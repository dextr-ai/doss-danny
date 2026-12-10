/* global beforeEach, describe, expect, it, jest */
import { CloudbedsAPIError } from '@/cloudbeds/errors';
import { CloudbedsReservationService } from '@/cloudbeds/services/reservationService';
import { CloudbedsRoom } from '@/cloudbeds/types';
import { SessionType } from '@/dtos/enum/SessionType';
import { BadRequestError } from '@/errors/BadRequestError';
import { PMSQuote } from '@/pms/types/Quote';
import { installPgMemTestContext } from '@/test/db/createPgMemTestContext';
import { RESERVATION_FLOW_FIXTURE_IDS } from '@/test/fixtures/reservationFlowFixture';
import { createTestRoomReservationService } from '@/test/stubs/createTestRoomReservationService';
import { StubPmsReservationService } from '@/test/stubs/StubPmsReservationService';
import { RoomReservationService } from '../roomReservationService';

const quote: PMSQuote = {
  amountCharged: 0,
  base_rate: 143.1,
  fees: 0,
  taxes: 21.47,
  total_amount: 164.57,
};

const GUEST = {
  check_in: '2099-01-07',
  check_out: '2099-01-09',
  customer_first_name: 'Test',
  customer_last_name: 'Guest',
  customer_phone_number: '+15559876543',
  session_type: SessionType.SMS,
  num_adults: 2,
  room_id: 101,
};

const ROOM_208: CloudbedsRoom = {
  roomID: 'r208',
  roomName: 'Room 208',
  roomTypeID: '101',
  roomTypeName: 'Artisan King',
};

describe('requested_room_number on a single-room booking', () => {
  const ctx = installPgMemTestContext();
  let service: RoomReservationService;
  let checkRequestedRoom: jest.Mock;

  function useCloudbedsPms() {
    checkRequestedRoom = jest.fn();
    const pms = Object.assign(
      Object.create(CloudbedsReservationService.prototype),
      new StubPmsReservationService({ quote }),
      { checkRequestedRoom },
    );
    service = createTestRoomReservationService({
      externalStubs: { pmsReservationService: pms },
      knex: ctx.knex,
    }).service;
  }

  const createSingle = (extra: Record<string, unknown>) =>
    service.createSingleRoomReservation(
      { ...GUEST, ...extra } as any,
      '+15559876543',
      RESERVATION_FLOW_FIXTURE_IDS.assistantPhoneNumber,
      '77777777-7777-7777-7777-777777777777',
      SessionType.SMS,
    );

  const savedRows = () =>
    ctx.knex('reservations').select('requested_room_id', 'requested_room_name');

  beforeEach(() => {
    useCloudbedsPms();
  });

  it('saves a free room of the booked type on the reservation', async () => {
    checkRequestedRoom.mockResolvedValue({ status: 'free', room: ROOM_208 });

    await createSingle({ requested_room_number: '208' });

    expect(checkRequestedRoom).toHaveBeenCalledWith(
      RESERVATION_FLOW_FIXTURE_IDS.hotelId,
      {
        roomTypeID: '101',
        startDate: '2099-01-07',
        endDate: '2099-01-09',
        roomNumber: '208',
      },
    );
    expect(await savedRows()).toEqual([
      { requested_room_id: 'r208', requested_room_name: 'Room 208' },
    ]);
  });

  it('accepts the room number as a number', async () => {
    checkRequestedRoom.mockResolvedValue({ status: 'free', room: ROOM_208 });

    await createSingle({ requested_room_number: 208 });

    expect(checkRequestedRoom).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ roomNumber: '208' }),
    );
  });

  it('refuses a taken room, naming the free rooms of that type, and books nothing', async () => {
    checkRequestedRoom.mockResolvedValue({
      status: 'taken',
      room: ROOM_208,
      freeRoomNames: ['308'],
    });

    const booking = createSingle({ requested_room_number: '208' });

    await expect(booking).rejects.toBeInstanceOf(BadRequestError);
    await expect(booking).rejects.toThrow(
      'Room 208 is not free for 2099-01-07 to 2099-01-09. Rooms of the same type free for those dates: 308.',
    );
    expect(await savedRows()).toEqual([]);
  });

  it('refuses a room of another type and names its room_id', async () => {
    checkRequestedRoom.mockResolvedValue({
      status: 'other_type',
      room: { ...ROOM_208, roomTypeID: '202', roomTypeName: 'Deluxe King' },
    });

    await expect(
      createSingle({ requested_room_number: '208' }),
    ).rejects.toThrow(
      'is a Deluxe King (room_id 202), not the room type in this booking',
    );
  });

  it('refuses a room number the hotel does not have', async () => {
    checkRequestedRoom.mockResolvedValue({ status: 'not_found' });

    await expect(
      createSingle({ requested_room_number: '999' }),
    ).rejects.toThrow("Room 999 is not one of this hotel's rooms.");
  });

  it('asks which room the guest means when the number matches several rooms', async () => {
    checkRequestedRoom.mockResolvedValue({
      status: 'ambiguous',
      roomNames: ['DK(1)', 'SK(1)'],
    });

    await expect(createSingle({ requested_room_number: '1' })).rejects.toThrow(
      'More than one room matches "1": DK(1), SK(1). Ask the guest which one they mean',
    );
  });

  it('refuses the booking with a clear message when Cloudbeds cannot be asked', async () => {
    checkRequestedRoom.mockRejectedValue(new CloudbedsAPIError('down', 502));

    await expect(
      createSingle({ requested_room_number: '208' }),
    ).rejects.toThrow(
      "Couldn't check Room 208 right now (Cloudbeds didn't answer: down). Book without requested_room_number",
    );
    expect(await savedRows()).toEqual([]);
  });

  it('does not check anything without a requested room', async () => {
    await createSingle({});

    expect(checkRequestedRoom).not.toHaveBeenCalled();
    expect(await savedRows()).toEqual([
      { requested_room_id: null, requested_room_name: null },
    ]);
  });

  it('ignores the request on a hotel that is not on Cloudbeds', async () => {
    service = createTestRoomReservationService({
      externalStubs: {
        pmsReservationService: new StubPmsReservationService({ quote }),
      },
      knex: ctx.knex,
    }).service;

    await createSingle({ requested_room_number: '208' });

    expect(await savedRows()).toEqual([
      { requested_room_id: null, requested_room_name: null },
    ]);
  });
});
