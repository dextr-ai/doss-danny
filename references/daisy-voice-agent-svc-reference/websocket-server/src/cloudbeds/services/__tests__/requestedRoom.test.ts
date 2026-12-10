import {
  CloudbedsAPIError,
  CloudbedsReservationRefusedError,
} from '@/cloudbeds/errors';
import {
  checkRequestedRoom,
  listCloudbedsRooms,
  postReservationWithRequestedRoom,
  settleRequestedRoom,
} from '@/cloudbeds/services/requestedRoom';
import { CloudbedsRoom } from '@/cloudbeds/types';
import { roomLabel } from '@/cloudbeds/utils/requestedRoom';
import { fakeCloudbedsRoomsClient } from '@/test/stubs/FakeCloudbedsRoomsClient';

const ARTISAN = '111';
const DELUXE = '222';
const SCOPE = { propertyID: 'prop-123', apiToken: 'tok', hotelId: 'hotel-1' };

function room(
  roomID: string,
  roomName: string,
  roomTypeID: string,
  extra: Partial<CloudbedsRoom> = {},
): CloudbedsRoom {
  return {
    roomID,
    roomName,
    roomTypeID,
    roomTypeName: roomTypeID === ARTISAN ? 'Artisan King' : 'Deluxe King',
    ...extra,
  };
}

const REQUEST = {
  roomTypeID: ARTISAN,
  startDate: '2026-12-05',
  endDate: '2026-12-07',
  roomNumber: '208',
};

describe('roomLabel', () => {
  it.each([
    ['208', 'Room 208'],
    ['Room 208', 'Room 208'],
    ['Unit 3', 'Unit 3'],
  ])('%s reads as %s', (name, label) => {
    expect(roomLabel(name)).toBe(label);
  });
});

describe('listCloudbedsRooms', () => {
  it('reads every page until a short one', async () => {
    const many = Array.from({ length: 230 }, (_, i) =>
      room(`r${i}`, String(i), ARTISAN),
    );
    const client = fakeCloudbedsRoomsClient(many);

    const rooms = await listCloudbedsRooms(
      client,
      { propertyIDs: 'prop-123' },
      SCOPE,
    );

    expect(rooms).toHaveLength(230);
    expect(client.getRooms.mock.calls.map(([q]) => q.pageNumber)).toEqual([
      1, 2, 3,
    ]);
  });

  it('throws instead of returning a partial list when pages never end', async () => {
    const client = fakeCloudbedsRoomsClient(
      Array.from({ length: 5000 }, (_, i) => room(`r${i}`, String(i), ARTISAN)),
    );

    await expect(
      listCloudbedsRooms(client, { propertyIDs: 'prop-123' }, SCOPE),
    ).rejects.toBeInstanceOf(CloudbedsAPIError);
  });
});

describe('checkRequestedRoom', () => {
  const ALL = [
    room('r208', '208', ARTISAN),
    room('r308', '308', ARTISAN),
    room('r202', 'Room 202', DELUXE),
  ];

  it('is free when the room is of the booked type and unassigned for the stay', async () => {
    const client = fakeCloudbedsRoomsClient(ALL, [ALL[0], ALL[1]]);

    await expect(checkRequestedRoom(client, SCOPE, REQUEST)).resolves.toEqual({
      status: 'free',
      room: ALL[0],
    });
    expect(client.getRooms).toHaveBeenLastCalledWith(
      expect.objectContaining({
        roomTypeID: ARTISAN,
        startDate: '2026-12-05',
        endDate: '2026-12-07',
      }),
      expect.anything(),
    );
  });

  it('matches a number to a room named "Room <number>"', async () => {
    const client = fakeCloudbedsRoomsClient(ALL, []);

    await expect(
      checkRequestedRoom(client, SCOPE, { ...REQUEST, roomNumber: '0202' }),
    ).resolves.toEqual({ status: 'other_type', room: ALL[2] });
  });

  it('is taken when the room is assigned or blocked for the stay, naming the free rooms of that type', async () => {
    const client = fakeCloudbedsRoomsClient(ALL, [
      room('r208', '208', ARTISAN, { roomBlocked: true }),
      ALL[1],
    ]);

    await expect(checkRequestedRoom(client, SCOPE, REQUEST)).resolves.toEqual({
      status: 'taken',
      room: ALL[0],
      freeRoomNames: ['308'],
    });
  });

  it('is not_found for a number no room has', async () => {
    const client = fakeCloudbedsRoomsClient(ALL);

    await expect(
      checkRequestedRoom(client, SCOPE, { ...REQUEST, roomNumber: '999' }),
    ).resolves.toEqual({ status: 'not_found' });
  });

  it('never matches a different name through a shared number', async () => {
    const client = fakeCloudbedsRoomsClient([
      room('w208', 'West 208', ARTISAN),
    ]);

    await expect(
      checkRequestedRoom(client, SCOPE, { ...REQUEST, roomNumber: 'East 208' }),
    ).resolves.toEqual({ status: 'not_found' });
  });

  it('takes a room asked for by its full name even when other rooms share its number', async () => {
    const dk1 = room('dk1', 'DK(1)', DELUXE);
    const client = fakeCloudbedsRoomsClient([
      dk1,
      room('dq1', 'DQ(1)', ARTISAN),
    ]);

    await expect(
      checkRequestedRoom(client, SCOPE, { ...REQUEST, roomNumber: 'dk(1)' }),
    ).resolves.toEqual({ status: 'other_type', room: dk1 });
  });

  it("picks the booked type's room when a number is reused across room types", async () => {
    const dq1 = room('dq1', 'DQ(1)', ARTISAN);
    const client = fakeCloudbedsRoomsClient(
      [room('dk1', 'DK(1)', DELUXE), dq1],
      [dq1],
    );

    await expect(
      checkRequestedRoom(client, SCOPE, { ...REQUEST, roomNumber: '1' }),
    ).resolves.toEqual({ status: 'free', room: dq1 });
  });

  it('is ambiguous when several rooms of other types share the number', async () => {
    const client = fakeCloudbedsRoomsClient([
      room('dk1', 'DK(1)', DELUXE),
      room('sk1', 'SK(1)', DELUXE),
    ]);

    await expect(
      checkRequestedRoom(client, SCOPE, { ...REQUEST, roomNumber: '1' }),
    ).resolves.toEqual({ status: 'ambiguous', roomNames: ['DK(1)', 'SK(1)'] });
  });

  it('lets a Cloudbeds error through', async () => {
    const client = fakeCloudbedsRoomsClient(ALL);
    client.getRooms.mockRejectedValue(new CloudbedsAPIError('boom', 502));

    await expect(
      checkRequestedRoom(client, SCOPE, REQUEST),
    ).rejects.toBeInstanceOf(CloudbedsAPIError);
  });
});

describe('settleRequestedRoom', () => {
  const BOOKING = {
    reservationID: 'CB-1',
    roomTypeID: ARTISAN,
    roomID: 'r208',
    roomName: '208',
    bookingId: 'BK1',
  };

  function settleClient(reservation: object) {
    return {
      getReservation: jest.fn().mockResolvedValue(reservation),
      postRoomAssign: jest.fn().mockResolvedValue(undefined),
      postReservationNote: jest
        .fn()
        .mockResolvedValue({ reservationNoteID: 'n1' }),
    };
  }
  const note = (client: ReturnType<typeof settleClient>) =>
    client.postReservationNote.mock.calls[0]?.[0]?.reservationNote;

  it('leaves a room that postReservation already assigned and notes it', async () => {
    const client = settleClient({
      assigned: [{ roomID: 'r208', roomTypeID: ARTISAN }],
    });

    await settleRequestedRoom(client as never, SCOPE, BOOKING);

    expect(client.postRoomAssign).not.toHaveBeenCalled();
    expect(note(client)).toBe(
      'Requested room: Room 208. The guest asked for it when booking with Dextr, and it is assigned.',
    );
  });

  it('assigns an unassigned room with postRoomAssign', async () => {
    const client = settleClient({
      assigned: [],
      unassigned: [{ roomTypeID: ARTISAN, subReservationID: 'CB-1' }],
    });

    await settleRequestedRoom(client as never, SCOPE, BOOKING);

    expect(client.postRoomAssign).toHaveBeenCalledWith(
      {
        propertyID: 'prop-123',
        reservationID: 'CB-1',
        subReservationID: 'CB-1',
        newRoomID: 'r208',
        roomTypeID: ARTISAN,
      },
      { apiToken: 'tok', hotelId: 'hotel-1' },
    );
    expect(note(client)).toContain('and it is assigned');
  });

  it('moves the room off the one Cloudbeds picked, naming it as oldRoomID', async () => {
    const client = settleClient({
      assigned: [
        { roomID: 'r308', roomTypeID: ARTISAN, subReservationID: 'CB-1' },
      ],
    });

    await settleRequestedRoom(client as never, SCOPE, BOOKING);

    expect(client.postRoomAssign).toHaveBeenCalledWith(
      expect.objectContaining({ oldRoomID: 'r308', newRoomID: 'r208' }),
      expect.anything(),
    );
  });

  it('asks staff to assign the room when postRoomAssign is refused', async () => {
    const client = settleClient({
      unassigned: [{ roomTypeID: ARTISAN, subReservationID: 'CB-1' }],
    });
    client.postRoomAssign.mockRejectedValue(
      new CloudbedsAPIError(
        'Scope required for this call was not granted by property',
        403,
      ),
    );

    await settleRequestedRoom(client as never, SCOPE, BOOKING);

    expect(note(client)).toBe(
      'Requested room: Room 208. The guest asked for it when booking with Dextr (it was free then), but it could not be assigned automatically. Please assign it if you can.',
    );
  });

  it("doesn't say the room failed when the reservation can't be read back", async () => {
    const client = settleClient({});
    client.getReservation.mockRejectedValue(new CloudbedsAPIError('down', 502));

    await settleRequestedRoom(client as never, SCOPE, BOOKING);

    expect(client.postRoomAssign).not.toHaveBeenCalled();
    expect(note(client)).toBe(
      'Requested room: Room 208. The guest asked for it when booking with Dextr (it was free then). Please check it is assigned.',
    );
  });

  it('never throws, even when Cloudbeds is down for the note too', async () => {
    const client = settleClient({});
    client.getReservation.mockRejectedValue(new CloudbedsAPIError('down', 502));
    client.postReservationNote.mockRejectedValue(
      new CloudbedsAPIError('down', 502),
    );

    await expect(
      settleRequestedRoom(client as never, SCOPE, BOOKING),
    ).resolves.toBeUndefined();
  });
});

describe('postReservationWithRequestedRoom', () => {
  const PAYLOADS = {
    withRoom: { propertyID: 'prop-123', rooms: [{ roomID: 'r208' }] },
    withoutRoom: { propertyID: 'prop-123', rooms: [{}] },
  } as never;
  const BOOK_SCOPE = { apiToken: 'tok', hotelId: 'hotel-1', bookingId: 'BK1' };

  function bookClient() {
    return {
      postReservation: jest.fn().mockResolvedValue({ reservationID: 'CB-1' }),
    };
  }

  it('books with the room when Cloudbeds accepts it', async () => {
    const client = bookClient();

    await expect(
      postReservationWithRequestedRoom(client as never, PAYLOADS, BOOK_SCOPE),
    ).resolves.toEqual({ reservationID: 'CB-1' });

    expect(client.postReservation).toHaveBeenCalledTimes(1);
    expect(client.postReservation.mock.calls[0][0]).toBe(
      (PAYLOADS as { withRoom: unknown }).withRoom,
    );
  });

  it('books the same stay without the room when Cloudbeds refuses it, so a paid guest still has a booking', async () => {
    const client = bookClient();
    client.postReservation.mockRejectedValueOnce(
      new CloudbedsReservationRefusedError('Room is not available', 200),
    );

    await expect(
      postReservationWithRequestedRoom(client as never, PAYLOADS, BOOK_SCOPE),
    ).resolves.toEqual({ reservationID: 'CB-1' });

    expect(client.postReservation).toHaveBeenCalledTimes(2);
    expect(client.postReservation.mock.calls[1][0]).toBe(
      (PAYLOADS as { withoutRoom: unknown }).withoutRoom,
    );
  });

  it.each([
    [
      'a network error or Cloudbeds 5xx',
      new CloudbedsAPIError('Network error', 500),
    ],
    ['an unexpected error', new Error('boom')],
  ])(
    'never retries after %s, since the reservation may already exist',
    async (_label, error) => {
      const client = bookClient();
      client.postReservation.mockRejectedValueOnce(error);

      await expect(
        postReservationWithRequestedRoom(client as never, PAYLOADS, BOOK_SCOPE),
      ).rejects.toBe(error);

      expect(client.postReservation).toHaveBeenCalledTimes(1);
    },
  );
});
