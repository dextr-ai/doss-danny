/* global URLSearchParams, beforeEach, describe, expect, it, jest */
const mockPost = jest.fn();

jest.mock('@/utils/httpClient', () => ({
  createHttpClient: jest.fn(() => ({
    get: jest.fn(),
    post: mockPost,
    interceptors: {
      request: { use: jest.fn() },
      response: { use: jest.fn() },
    },
  })),
}));

import { CloudbedsClient } from '@/cloudbeds/client/CloudbedsClient';
import {
  CloudbedsAPIError,
  CloudbedsConfigurationError,
} from '@/cloudbeds/errors';

describe('CloudbedsClient.postCharge', () => {
  let client: CloudbedsClient;
  const ctx = { apiToken: 'cbat_test', hotelId: 'hotel-1' };
  const charge = {
    propertyID: '316912',
    reservationID: '4707276166073',
    amount: '260.01',
    currency: 'usd',
    description: 'Booking BK33384',
    isDeposit: true,
    redirectUrl: 'https://secure.dextr.ai/booking/success',
  };

  beforeEach(() => {
    mockPost.mockReset().mockResolvedValue({
      status: 200,
      data: {
        success: true,
        data: {
          paymentID: 'pay-1',
          transactionID: 'tx-1',
          paymentStatus: 'successful',
        },
      },
    });
    client = new CloudbedsClient();
  });

  it('sends the stored card as cardToken in the form body', async () => {
    const result = await client.postCharge(
      { ...charge, cardToken: '103203145' },
      ctx,
    );

    const [path, body, options] = mockPost.mock.calls[0];
    expect(path).toBe('/postCharge');
    expect(options.headers['Content-Type']).toBe(
      'application/x-www-form-urlencoded',
    );
    const form = new URLSearchParams(body);
    expect(Object.fromEntries(form)).toEqual({
      propertyID: '316912',
      reservationID: '4707276166073',
      cardToken: '103203145',
      amount: '260.01',
      currency: 'usd',
      description: 'Booking BK33384',
      isDeposit: 'true',
      redirectUrl: 'https://secure.dextr.ai/booking/success',
    });
    expect(form.has('paymentMethodId')).toBe(false);
    expect(result.paymentStatus).toBe('successful');
  });

  it('refuses a charge with neither cardToken nor paymentMethodId, before calling Cloudbeds', async () => {
    await expect(client.postCharge(charge, ctx)).rejects.toThrow(
      CloudbedsConfigurationError,
    );
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('refuses a charge with both cardToken and paymentMethodId, before calling Cloudbeds', async () => {
    await expect(
      client.postCharge(
        { ...charge, cardToken: '103203145', paymentMethodId: 'cbpm1_x' },
        ctx,
      ),
    ).rejects.toThrow('exactly one of cardToken or paymentMethodId');
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('reports a success: false answer as a Cloudbeds refusal (below 500)', async () => {
    mockPost.mockResolvedValue({
      status: 200,
      data: { success: false, message: 'An unexpected error occurred' },
    });

    const error = await client
      .postCharge({ ...charge, cardToken: '103203145' }, ctx)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(CloudbedsAPIError);
    expect((error as CloudbedsAPIError).statusCode).toBe(200);
  });
});
