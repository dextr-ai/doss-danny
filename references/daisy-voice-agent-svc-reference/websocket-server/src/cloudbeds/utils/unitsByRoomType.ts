import { CloudbedsRoomType } from '../types/RoomTypesResponse';

/**
 * Units bookable per room type across Cloudbeds availability rows from any
 * source (getRoomTypes, getAvailableRoomTypes and its rate plan rows). Each
 * rate plan row repeats its room type's `roomsAvailable`, so a room type gets
 * the most any row shows for it, never the sum.
 */
export function unitsByRoomType(
  rows: CloudbedsRoomType[],
): Map<string, number> {
  const units = new Map<string, number>();
  for (const row of rows) {
    const id = String(row.roomTypeID);
    units.set(
      id,
      Math.max(units.get(id) ?? 0, Number(row.roomsAvailable) || 0),
    );
  }
  return units;
}
