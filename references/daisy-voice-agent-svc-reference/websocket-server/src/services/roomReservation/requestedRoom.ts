import { CloudbedsAPIError } from '../../cloudbeds/errors';
import { CloudbedsReservationService } from '../../cloudbeds/services/reservationService';
import { roomLabel } from '../../cloudbeds/utils/requestedRoom';
import { BadRequestError } from '../../errors/BadRequestError';
import { IPMSReservationService } from '../../pms/types/IPMSReservationService';
import { KpiStat, logKpi } from '../../utils/kpiLogger';
import logger from '../../utils/logger';

/**
 * The specific room a guest asked for, as reservation columns: checked free
 * and of the booked room type. Cloudbeds only; other PMSs ignore the request.
 * Anything that stops the room being booked (it doesn't exist, is another
 * type, is taken, or Cloudbeds can't be asked) refuses the booking with a
 * message the agent can act on.
 */
export async function resolveRequestedRoom(
  pmsService: IPMSReservationService,
  hotelId: string,
  request: {
    roomTypeID: string;
    checkIn: string;
    checkOut: string;
    asked?: string | number | null;
  },
): Promise<{ requested_room_id?: string; requested_room_name?: string }> {
  const asked =
    request.asked === undefined || request.asked === null
      ? ''
      : String(request.asked).trim();
  if (!asked) return {};
  if (!(pmsService instanceof CloudbedsReservationService)) {
    logger.info(
      'resolveRequestedRoom: requested room ignored, hotel is not on Cloudbeds',
      { hotelId },
    );
    return {};
  }

  let check;
  try {
    check = await pmsService.checkRequestedRoom(hotelId, {
      roomTypeID: request.roomTypeID,
      startDate: request.checkIn,
      endDate: request.checkOut,
      roomNumber: asked,
    });
  } catch (error) {
    if (!(error instanceof CloudbedsAPIError)) throw error;
    logKpi({
      stat: KpiStat.CloudbedsRequestedRoomCheckFailed,
      value: 1,
      contextName: 'resolveRequestedRoom',
      clientId: hotelId,
    });
    throw new BadRequestError(
      `Couldn't check ${roomLabel(asked)} right now (Cloudbeds didn't answer: ${error.message}). Book without requested_room_number and pass the room request to the manager on duty.`,
    );
  }

  logger.info('resolveRequestedRoom: requested room checked', {
    hotelId,
    asked,
    status: check.status,
  });
  switch (check.status) {
    case 'free':
      return {
        requested_room_id: String(check.room.roomID),
        requested_room_name: check.room.roomName,
      };
    case 'not_found':
      throw new BadRequestError(
        `${roomLabel(asked)} is not one of this hotel's rooms. Send just the room number (for example 208), ask the guest to check it, or book without requested_room_number.`,
      );
    case 'other_type':
      throw new BadRequestError(
        `${roomLabel(check.room.roomName)} is a ${check.room.roomTypeName} (room_id ${check.room.roomTypeID}), not the room type in this booking. Check availability and the price for the ${check.room.roomTypeName}, then book room_id ${check.room.roomTypeID} with requested_room_number ${asked}; or book without requested_room_number.`,
      );
    case 'ambiguous':
      throw new BadRequestError(
        `More than one room matches "${asked}": ${check.roomNames.join(', ')}. Ask the guest which one they mean, or book without requested_room_number.`,
      );
    case 'taken': {
      const others = check.freeRoomNames.join(', ');
      throw new BadRequestError(
        `${roomLabel(check.room.roomName)} is not free for ${request.checkIn} to ${request.checkOut}. ` +
          (others
            ? `Rooms of the same type free for those dates: ${others}. Offer one of these, or book without requested_room_number.`
            : 'No other room of this type can be picked for those dates; book without requested_room_number.'),
      );
    }
  }
}
