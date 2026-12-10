import { KpiStat, KpiStatValue, logKpi } from '../../utils/kpiLogger';
import logger from '../../utils/logger';
import type { CloudbedsClient } from '../client/CloudbedsClient';
import { CloudbedsAPIError, CloudbedsReservationRefusedError } from '../errors';
import {
  CloudbedsGetRoomsQuery,
  CloudbedsPostReservationRequest,
  CloudbedsPostReservationResponseData,
  CloudbedsRoom,
} from '../types';
import { extractRoomNumber } from '../utils/extractRoomNumber';
import { roomLabel } from '../utils/requestedRoom';

type RoomsClient = Pick<CloudbedsClient, 'getRooms'>;
type SettleClient = Pick<
  CloudbedsClient,
  'getReservation' | 'postRoomAssign' | 'postReservationNote'
>;
type BookClient = Pick<CloudbedsClient, 'postReservation'>;

export interface CloudbedsCallScope {
  propertyID: string;
  apiToken: string;
  hotelId: string;
}

/** checkRequestedRoom's answer for the room a guest asked for. */
export type CloudbedsRequestedRoomCheck =
  | { status: 'free'; room: CloudbedsRoom }
  | { status: 'not_found' }
  | { status: 'other_type'; room: CloudbedsRoom }
  | { status: 'ambiguous'; roomNames: string[] }
  | { status: 'taken'; room: CloudbedsRoom; freeRoomNames: string[] };

const ROOMS_PAGE_SIZE = 100;
const ROOMS_MAX_PAGES = 20;

const SETTLE_KPI: Record<
  'assigned' | 'not_assigned' | 'unchecked',
  KpiStatValue
> = {
  assigned: KpiStat.CloudbedsRequestedRoomAssigned,
  not_assigned: KpiStat.CloudbedsRequestedRoomNotAssigned,
  unchecked: KpiStat.CloudbedsRequestedRoomUnchecked,
};

const CHECK_KPI: Record<CloudbedsRequestedRoomCheck['status'], KpiStatValue> = {
  free: KpiStat.CloudbedsRequestedRoomFree,
  not_found: KpiStat.CloudbedsRequestedRoomNotFound,
  other_type: KpiStat.CloudbedsRequestedRoomOtherType,
  ambiguous: KpiStat.CloudbedsRequestedRoomAmbiguous,
  taken: KpiStat.CloudbedsRequestedRoomTaken,
};

/**
 * Every physical room `getRooms` returns for the query, page by page (100
 * per page). Throws rather than return a partial list when the last page is
 * never reached.
 */
export async function listCloudbedsRooms(
  client: RoomsClient,
  query: Omit<CloudbedsGetRoomsQuery, 'pageNumber' | 'pageSize'>,
  ctx: { apiToken: string; hotelId: string },
): Promise<CloudbedsRoom[]> {
  const rooms: CloudbedsRoom[] = [];
  for (let pageNumber = 1; pageNumber <= ROOMS_MAX_PAGES; pageNumber++) {
    const page = (
      await client.getRooms(
        { ...query, pageSize: ROOMS_PAGE_SIZE, pageNumber },
        ctx,
      )
    ).flatMap((property) => property.rooms ?? []);
    rooms.push(...page);
    if (page.length < ROOMS_PAGE_SIZE) return rooms;
  }
  throw new CloudbedsAPIError(
    `getRooms returned more than ${ROOMS_MAX_PAGES * ROOMS_PAGE_SIZE} rooms for property ${query.propertyIDs}`,
    502,
  );
}

/**
 * The rooms a guest's request names: the room whose name it is, or, for a
 * request that is only digits ("208"), the rooms whose room number (the
 * trailing number of the Cloudbeds room name, as everywhere else in Daisy)
 * is that number. Any other text has to be a room's exact name.
 */
function roomsNamed(rooms: CloudbedsRoom[], asked: string): CloudbedsRoom[] {
  const wanted = asked.trim().toLowerCase();
  const named = rooms.filter(
    (room) => String(room.roomName).trim().toLowerCase() === wanted,
  );
  if (named.length || !/^\d+$/.test(wanted)) return named;
  return rooms.filter((room) => {
    const number = extractRoomNumber(room.roomName);
    return number !== null && Number(number) === Number(wanted);
  });
}

/**
 * Finds the physical room a guest asked for and checks it is of
 * `roomTypeID` and free for the stay. getRooms with startDate/endDate lists
 * only the rooms not assigned to a reservation on those nights; blocked and
 * virtual rooms never count as free. A number shared by rooms of several
 * types picks the booked type's room. Cloudbeds errors are thrown.
 */
export async function checkRequestedRoom(
  client: RoomsClient,
  scope: CloudbedsCallScope,
  request: {
    roomTypeID: string;
    startDate: string;
    endDate: string;
    roomNumber: string;
  },
): Promise<CloudbedsRequestedRoomCheck> {
  const { propertyID, apiToken, hotelId } = scope;
  const ctx = { apiToken, hotelId };
  const check = await decide();
  logKpi({
    stat: CHECK_KPI[check.status],
    value: 1,
    contextName: 'checkRequestedRoom',
    clientId: hotelId,
  });
  return check;

  async function decide(): Promise<CloudbedsRequestedRoomCheck> {
    const rooms = (
      await listCloudbedsRooms(client, { propertyIDs: propertyID }, ctx)
    ).filter((room) => !room.isVirtual);
    const matches = roomsNamed(rooms, request.roomNumber);
    if (matches.length === 0) return { status: 'not_found' };
    const ofType = matches.filter(
      (room) => String(room.roomTypeID) === request.roomTypeID,
    );
    if (ofType.length === 0 && matches.length === 1) {
      return { status: 'other_type', room: matches[0] };
    }
    if (ofType.length !== 1) {
      return {
        status: 'ambiguous',
        roomNames: (ofType.length ? ofType : matches).map((r) => r.roomName),
      };
    }
    const [room] = ofType;

    const free = (
      await listCloudbedsRooms(
        client,
        {
          propertyIDs: propertyID,
          roomTypeID: request.roomTypeID,
          startDate: request.startDate,
          endDate: request.endDate,
        },
        ctx,
      )
    ).filter(
      (r) =>
        !r.isVirtual &&
        !r.roomBlocked &&
        String(r.roomTypeID) === request.roomTypeID,
    );
    if (free.some((r) => String(r.roomID) === String(room.roomID))) {
      return { status: 'free', room };
    }
    return {
      status: 'taken',
      room,
      freeRoomNames: free.map((r) => r.roomName),
    };
  }
}

/**
 * After postReservation: puts the room the guest asked for on the
 * reservation and tries to leave staff a note either way. postReservation's
 * roomID only sticks when the property allows it; otherwise postRoomAssign
 * (scope write:room) assigns it, moving the room off whatever Cloudbeds
 * picked. Never throws, because the booking is already made.
 */
export async function settleRequestedRoom(
  client: SettleClient,
  scope: CloudbedsCallScope,
  booking: {
    reservationID: string;
    roomTypeID: string;
    roomID: string;
    roomName: string;
    bookingId: string;
  },
): Promise<void> {
  const logPrefix = 'settleRequestedRoom';
  const { propertyID, apiToken, hotelId } = scope;
  const ctx = { apiToken, hotelId };
  const { reservationID, roomTypeID, roomID, roomName, bookingId } = booking;

  let assigned = false;
  let checked = false;
  try {
    const full = await client.getReservation(
      { propertyID, reservationID },
      ctx,
    );
    checked = true;
    assigned = (full.assigned ?? []).some(
      (room) => String(room.roomID) === roomID,
    );
    if (!assigned) {
      const current = [
        ...(full.assigned ?? []),
        ...(full.unassigned ?? []),
      ].filter((room) => String(room.roomTypeID) === roomTypeID)[0];
      await client.postRoomAssign(
        {
          propertyID,
          reservationID,
          ...(current?.subReservationID && {
            subReservationID: current.subReservationID,
          }),
          ...(current?.roomID && { oldRoomID: String(current.roomID) }),
          newRoomID: roomID,
          roomTypeID,
        },
        ctx,
      );
      assigned = true;
    }
  } catch (error) {
    logger.warn(`${logPrefix}: could not assign the requested room`, {
      booking_id: bookingId,
      cloudbeds_reservation_id: reservationID,
      room_id: roomID,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  // Not read back: the roomID sent at booking may well have stuck, so the note doesn't say it failed.
  const outcome = assigned
    ? 'assigned'
    : checked
      ? 'not_assigned'
      : 'unchecked';
  logger.info(`${logPrefix}: requested room ${outcome}`, {
    booking_id: bookingId,
    cloudbeds_reservation_id: reservationID,
    room_id: roomID,
  });
  logKpi({
    stat: SETTLE_KPI[outcome],
    value: 1,
    contextName: logPrefix,
    clientId: hotelId,
    contextId: reservationID,
  });

  const label = roomLabel(roomName);
  const reservationNote = {
    assigned: `Requested room: ${label}. The guest asked for it when booking with Dextr, and it is assigned.`,
    not_assigned: `Requested room: ${label}. The guest asked for it when booking with Dextr (it was free then), but it could not be assigned automatically. Please assign it if you can.`,
    unchecked: `Requested room: ${label}. The guest asked for it when booking with Dextr (it was free then). Please check it is assigned.`,
  }[outcome];
  try {
    await client.postReservationNote(
      { propertyID, reservationID, reservationNote },
      ctx,
    );
  } catch (error) {
    logger.warn(`${logPrefix}: could not add the requested-room note`, {
      booking_id: bookingId,
      cloudbeds_reservation_id: reservationID,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * postReservation with the requested room. The room was free when the booking was started, but the
 * guest pays first and Cloudbeds is called after: if someone else took the room in between and Cloudbeds
 * refuses it, the same stay is booked once without the room, so a guest who has paid still gets a booking
 * (settleRequestedRoom then asks staff to assign the room). Only an explicit refusal (success:false) is
 * retried: a network error, a 5xx or an empty or malformed answer may mean the reservation was created,
 * and a second call would double-book.
 */
export async function postReservationWithRequestedRoom(
  client: BookClient,
  payloads: {
    withRoom: CloudbedsPostReservationRequest;
    withoutRoom: CloudbedsPostReservationRequest;
  },
  scope: Omit<CloudbedsCallScope, 'propertyID'> & { bookingId: string },
): Promise<CloudbedsPostReservationResponseData> {
  const ctx = { apiToken: scope.apiToken, hotelId: scope.hotelId };
  try {
    return await client.postReservation(payloads.withRoom, ctx);
  } catch (error) {
    if (!(error instanceof CloudbedsReservationRefusedError)) throw error;
    logger.warn(
      'postReservationWithRequestedRoom: Cloudbeds refused the requested room; booking without it',
      { booking_id: scope.bookingId, error: error.message },
    );
    logKpi({
      stat: KpiStat.CloudbedsRequestedRoomRefusedAtBooking,
      value: 1,
      contextName: 'postReservationWithRequestedRoom',
      clientId: scope.hotelId,
      contextId: scope.bookingId,
    });
    return client.postReservation(payloads.withoutRoom, ctx);
  }
}
