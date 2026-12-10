/* global afterEach, beforeEach, describe, expect, it, jest */
import { createHttpClient } from '@/utils/httpClient';
import logger from '@/utils/logger';

const PHONE = '19108918338';

describe('createHttpClient redactParams', () => {
  let info: jest.SpyInstance;

  beforeEach(() => {
    info = jest.spyOn(logger, 'info').mockImplementation(() => logger);
  });

  afterEach(() => {
    info.mockRestore();
  });

  function client(redactParams?: (params: unknown) => unknown) {
    return createHttpClient('stub', {
      baseURL: 'https://example.invalid/',
      redactParams,
      adapter: async (requestConfig) => ({
        config: requestConfig,
        data: {},
        headers: {},
        status: 200,
        statusText: 'OK',
      }),
    });
  }

  function loggedParams(): unknown {
    const call = info.mock.calls.find(([m]) => m === 'stub Request');
    return (call?.[1] as { params: unknown }).params;
  }

  it('logs the query parameters through the redactor', async () => {
    const mask = (params: unknown) => ({
      ...(params as Record<string, unknown>),
      guestPhone: '•••8338',
    });

    await client(mask).get('getGuestList', {
      params: { propertyIDs: '1', guestPhone: PHONE },
    });

    expect(loggedParams()).toEqual({ propertyIDs: '1', guestPhone: '•••8338' });
  });

  it('sends the real parameters to the server', async () => {
    const response = await client(() => '[redacted]').get('getGuestList', {
      params: { guestPhone: PHONE },
    });

    expect(response.config.params).toEqual({ guestPhone: PHONE });
  });

  it('logs the parameters unchanged without a redactor', async () => {
    await client().get('getGuestList', { params: { guestPhone: PHONE } });

    expect(loggedParams()).toEqual({ guestPhone: PHONE });
  });
});
