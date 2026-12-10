/* global describe, expect, it, jest */
import { CloudbedsClient } from '@/cloudbeds/client/CloudbedsClient';
import {
  CloudbedsAPIError,
  CloudbedsReservationRefusedError,
} from '@/cloudbeds/errors';
import { postReservationWithRequestedRoom } from '@/cloudbeds/services/requestedRoom';

describe('CloudbedsClient.postReservation answers', () => {
  const ctx = { apiToken: 'cbat_test', hotelId: 'hotel-1' };
  const payload = { propertyID: '320454' } as never;

  function clientAnswering(...answers: unknown[]) {
    const client = new CloudbedsClient();
    const post = jest.fn();
    for (const data of answers) {
      post.mockResolvedValueOnce({ status: 200, data });
    }
    (
      client as unknown as { axiosInstance: { post: jest.Mock } }
    ).axiosInstance = { post } as never;
    return Object.assign(client, { post });
  }

  it('returns the reservation on success', async () => {
    const client = clientAnswering({ success: true, reservationID: 'CB-1' });

    await expect(client.postReservation(payload, ctx)).resolves.toMatchObject({
      reservationID: 'CB-1',
    });
  });

  it('marks an explicit success:false as a refusal (no reservation was made)', async () => {
    const client = clientAnswering({
      success: false,
      message: 'Room is not available',
    });

    await expect(client.postReservation(payload, ctx)).rejects.toBeInstanceOf(
      CloudbedsReservationRefusedError,
    );
  });

  it.each([
    ['an empty body', ''],
    ['a body without success', { reservationID: 'CB-1' }],
  ])(
    'does not call %s a refusal, since the reservation may exist',
    async (_label, data) => {
      const client = clientAnswering(data);

      const error = await client.postReservation(payload, ctx).catch((e) => e);

      expect(error).toBeInstanceOf(CloudbedsAPIError);
      expect(error).not.toBeInstanceOf(CloudbedsReservationRefusedError);
    },
  );

  describe('booking with a requested room', () => {
    const payloads = {
      withRoom: { propertyID: '320454', rooms: [{ roomID: 'r208' }] },
      withoutRoom: { propertyID: '320454', rooms: [{}] },
    } as never;
    const scope = {
      apiToken: 'cbat_test',
      hotelId: 'hotel-1',
      bookingId: 'BK1',
    };

    it.each([
      ['an empty body', ''],
      ['a body without success', { reservationID: 'CB-1' }],
    ])('posts exactly once after %s', async (_label, data) => {
      const client = clientAnswering(data, {
        success: true,
        reservationID: 'CB-2',
      });

      await expect(
        postReservationWithRequestedRoom(client, payloads, scope),
      ).rejects.toBeInstanceOf(CloudbedsAPIError);

      expect(client.post).toHaveBeenCalledTimes(1);
    });

    it('posts again without the room after an explicit refusal', async () => {
      const client = clientAnswering(
        { success: false, message: 'Room is not available' },
        { success: true, reservationID: 'CB-2' },
      );

      await expect(
        postReservationWithRequestedRoom(client, payloads, scope),
      ).resolves.toMatchObject({ reservationID: 'CB-2' });

      expect(client.post).toHaveBeenCalledTimes(2);
    });
  });
});
