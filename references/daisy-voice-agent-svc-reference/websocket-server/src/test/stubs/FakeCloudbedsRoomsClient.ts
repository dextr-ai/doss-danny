/* global jest */
import type { CloudbedsClient } from '../../cloudbeds/client/CloudbedsClient';
import { CloudbedsGetRoomsQuery, CloudbedsRoom } from '../../cloudbeds/types';

export type FakeCloudbedsRoomsClient = Pick<CloudbedsClient, 'getRooms'> & {
  getRooms: jest.Mock;
};

/**
 * A Cloudbeds `getRooms` fake for one property: `allRooms` without dates,
 * `freeRooms` (rooms unassigned for the stay) with startDate/endDate. It
 * filters by `roomTypeID` and pages by `pageSize`/`pageNumber` like Cloudbeds.
 */
export function fakeCloudbedsRoomsClient(
  allRooms: CloudbedsRoom[],
  freeRooms: CloudbedsRoom[] = [],
  propertyID = 'prop-123',
): FakeCloudbedsRoomsClient {
  const getRooms = jest.fn(async (query: CloudbedsGetRoomsQuery) => {
    const types = query.roomTypeID?.split(',');
    const rows = (query.startDate ? freeRooms : allRooms).filter(
      (room) => !types || types.includes(String(room.roomTypeID)),
    );
    const page = query.pageNumber ?? 1;
    const size = query.pageSize ?? 100;
    return [{ propertyID, rooms: rows.slice((page - 1) * size, page * size) }];
  });
  return { getRooms } as unknown as FakeCloudbedsRoomsClient;
}
