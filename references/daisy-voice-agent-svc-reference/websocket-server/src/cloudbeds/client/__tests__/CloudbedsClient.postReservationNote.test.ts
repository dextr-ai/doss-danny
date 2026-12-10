/* global URLSearchParams, beforeEach, describe, expect, it, jest */
const mockPost = jest.fn();

jest.mock('@/utils/httpClient', () => ({
  createHttpClient: jest.fn(() => ({
    get: jest.fn(),
    post: mockPost,
    put: jest.fn(),
    interceptors: {
      request: { use: jest.fn() },
      response: { use: jest.fn() },
    },
  })),
}));

jest.mock('@/utils/kpiLogger', () => ({
  ...jest.requireActual('@/utils/kpiLogger'),
  logKpi: jest.fn(),
}));

import { CloudbedsClient } from '@/cloudbeds/client/CloudbedsClient';
import { CloudbedsAPIError } from '@/cloudbeds/errors';
import { KpiStat, logKpi } from '@/utils/kpiLogger';

describe('CloudbedsClient.postReservationNote', () => {
  let client: CloudbedsClient;
  const ctx = { apiToken: 'cbat_test', hotelId: 'hotel-1' };
  const note = {
    propertyID: '320454',
    reservationID: '3475087043412',
    reservationNote:
      'Danny (AI): The guest gave this contact number: +13605550142 (not verified; the guest profile was not changed).',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockPost.mockReset().mockResolvedValue({
      status: 200,
      data: { success: true, reservationNoteID: 'note-1' },
    });
    client = new CloudbedsClient();
  });

  it('POSTs the note as a form body that the request log does not write out', async () => {
    await expect(client.postReservationNote(note, ctx)).resolves.toEqual({
      reservationNoteID: 'note-1',
    });

    const [path, body, options] = mockPost.mock.calls[0];
    expect(path).toBe('/postReservationNote');
    expect(options.headers['Content-Type']).toBe(
      'application/x-www-form-urlencoded',
    );
    expect(body).toBeInstanceOf(URLSearchParams);
    expect(JSON.stringify(body)).toBe('{}');
    expect(Object.fromEntries(new URLSearchParams(body))).toEqual(note);
    expect(logKpi).toHaveBeenCalledWith(
      expect.objectContaining({
        stat: KpiStat.CloudbedsApiPostReservationNote,
      }),
    );
  });

  it('reports a success: false answer as a Cloudbeds refusal', async () => {
    mockPost.mockResolvedValue({
      status: 200,
      data: { success: false, message: 'Access denied' },
    });

    const error = await client
      .postReservationNote(note, ctx)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(CloudbedsAPIError);
    expect((error as CloudbedsAPIError).message).toBe('Access denied');
    expect(logKpi).toHaveBeenCalledWith(
      expect.objectContaining({
        stat: KpiStat.CloudbedsApiPostReservationNoteError,
      }),
    );
  });
});
