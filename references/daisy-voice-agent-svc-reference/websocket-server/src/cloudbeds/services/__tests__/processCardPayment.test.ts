/* global beforeEach, describe, expect, it, jest */
jest.mock('@/cloudbeds/client/CloudbedsClient', () => ({
  __esModule: true,
  default: { postCreditCard: jest.fn() },
}));
jest.mock('@/cloudbeds/services/cloudbedsCredentials', () => ({
  resolveCloudbedsCredentials: jest.fn().mockResolvedValue({
    propertyID: '316912',
    apiToken: 'token',
    hotelId: 'hotel-1',
  }),
}));

import cloudbedsClient from '@/cloudbeds/client/CloudbedsClient';
import { CloudbedsSdkPaymentProviderService } from '@/cloudbeds/services/CloudbedsSdkPaymentProviderService';

const postCreditCard = cloudbedsClient.postCreditCard as jest.Mock;

describe('CloudbedsSdkPaymentProviderService.processCardPayment', () => {
  const service = new CloudbedsSdkPaymentProviderService({} as never);
  const params = {
    hotelId: 'hotel-1',
    cloudbedsReservationId: 'CB-1',
    paymentMethodId: 'cbpm1_test',
    returnUrl: 'https://secure.dextr.ai/booking/success',
  };

  beforeEach(() => {
    postCreditCard.mockReset();
  });

  it('stores the card with the Payment Element token and returns the stored card ids', async () => {
    // The shape The 1850 got back on Nov 3: cardID is a number, and the
    // paymentMethodId is the same card written as a UUID (0x626C149).
    postCreditCard.mockResolvedValue({
      cardID: 103203145,
      cardNumber: '1234',
      cardType: 'master',
      redirectUrl: null,
      paymentMethodId: '10000000-0000-0000-0000-00000626C149',
    });

    const result = await service.processCardPayment(params);

    expect(postCreditCard).toHaveBeenCalledWith(
      {
        propertyID: '316912',
        reservationID: 'CB-1',
        paymentMethodId: 'cbpm1_test',
        returnUrl: 'https://secure.dextr.ai/booking/success',
      },
      { apiToken: 'token', hotelId: 'hotel-1' },
    );
    expect(result).toEqual({
      cardId: '103203145',
      storedPaymentMethodId: '10000000-0000-0000-0000-00000626C149',
      redirectUrl: null,
    });
  });

  it('returns no card id when Cloudbeds sends none', async () => {
    postCreditCard.mockResolvedValue({
      cardNumber: '1234',
      cardType: 'visa',
      redirectUrl: 'https://3ds.example/challenge',
    });

    const result = await service.processCardPayment(params);

    expect(result).toEqual({
      cardId: null,
      storedPaymentMethodId: null,
      redirectUrl: 'https://3ds.example/challenge',
    });
  });
});
