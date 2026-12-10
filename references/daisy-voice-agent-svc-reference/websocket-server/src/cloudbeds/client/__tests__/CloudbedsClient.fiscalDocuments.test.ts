/* global afterEach, describe, expect, it, jest */
import { CloudbedsClient } from '@/cloudbeds/client/CloudbedsClient';
import { CloudbedsConfigurationError } from '@/cloudbeds/errors';
import config from '@/config';

const CTX = { apiToken: 'cbat_test', propertyID: '316912', hotelId: 'h-1' };

describe('CloudbedsClient fiscal-document calls', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each(['', 'not a url'])(
    'refuse to run when CLOUDBEDS_BASE_URL is %p, instead of calling a relative URL',
    async (baseUrl) => {
      jest.replaceProperty(config, 'CLOUDBEDS_BASE_URL', baseUrl);
      const client = new CloudbedsClient();

      await expect(
        client.getReservationFiscalDocuments('4156979090959', CTX),
      ).rejects.toThrow(CloudbedsConfigurationError);
      await expect(
        client.emailFiscalDocument('880001', ['a@b.example'], CTX),
      ).rejects.toThrow(CloudbedsConfigurationError);
      await expect(
        client.getReservationSourceId('4156979090959', CTX),
      ).rejects.toThrow(CloudbedsConfigurationError);
      await expect(
        client.createReservationInvoice(
          {
            sourceId: 1,
            sourceKind: 'RESERVATION',
            recipient: { type: 'GUEST', id: 2 },
            emails: ['a@b.example'],
          },
          CTX,
        ),
      ).rejects.toThrow(CloudbedsConfigurationError);
    },
  );
});
