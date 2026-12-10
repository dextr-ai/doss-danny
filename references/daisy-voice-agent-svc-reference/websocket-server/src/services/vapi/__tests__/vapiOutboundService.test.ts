/* global beforeEach, describe, expect, it, jest */
import axios from 'axios';
import logger from '../../../utils/logger';
import { VapiOutboundService } from '../vapiOutboundService';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

jest.mock('../../../config', () => ({
  __esModule: true,
  default: {
    VAPI_API_KEY: 'test-api-key',
    VAPI_API_BASE_URL: 'https://api.vapi.ai',
    API_TIMEOUT: 30000,
  },
}));

jest.mock('../../../utils/logger', () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

describe('VapiOutboundService', () => {
  let service: VapiOutboundService;

  beforeEach(() => {
    jest.clearAllMocks();
    mockedAxios.isAxiosError.mockImplementation(
      (err: unknown) => !!(err as { isAxiosError?: boolean })?.isAxiosError,
    );
    service = new VapiOutboundService();
  });

  describe('findPhoneNumberId', () => {
    it("returns the id of the VAPI number that is the hotel's, compared on its last 10 digits", async () => {
      mockedAxios.get.mockResolvedValue({
        data: [
          { id: 'pn-other', number: '+15551111111', twilioAuthToken: 'x' },
          { id: 'pn-hotel', number: '+18285550100', twilioAuthToken: 'y' },
        ],
      });

      await expect(
        service.findPhoneNumberId('18285550100', { timeoutMs: 4000 }),
      ).resolves.toBe('pn-hotel');
      expect(mockedAxios.get).toHaveBeenCalledWith(
        'https://api.vapi.ai/phone-number',
        expect.objectContaining({
          params: { limit: 1000 },
          timeout: 4000,
          headers: { Authorization: 'Bearer test-api-key' },
        }),
      );
    });

    it('returns null when VAPI has no such number', async () => {
      mockedAxios.get.mockResolvedValue({
        data: [{ id: 'pn-other', number: '+15551111111' }, { id: 'pn-sip' }],
      });

      await expect(
        service.findPhoneNumberId('18285550100'),
      ).resolves.toBeNull();
    });

    it('throws when VAPI cannot be read', async () => {
      mockedAxios.get.mockRejectedValue(new Error('Network Error'));

      await expect(service.findPhoneNumberId('18285550100')).rejects.toThrow(
        'Network Error',
      );
    });
  });

  describe('createOutboundCall', () => {
    const body = {
      phone_number_id: 'pn-hotel',
      customer_number: '+15555550101',
      assistant: { firstMessage: 'Alert' },
    };

    it('sends the transient assistant, with the timeout asked for', async () => {
      mockedAxios.post.mockResolvedValue({ data: { id: 'call-1' } });

      await expect(
        service.createOutboundCall(body, { timeoutMs: 6000 }),
      ).resolves.toEqual({ id: 'call-1' });
      expect(mockedAxios.post).toHaveBeenCalledWith(
        'https://api.vapi.ai/call',
        {
          phoneNumberId: 'pn-hotel',
          customer: { number: '+15555550101' },
          assistant: { firstMessage: 'Alert' },
        },
        expect.objectContaining({ timeout: 6000 }),
      );
    });

    it('keeps API_TIMEOUT by default', async () => {
      mockedAxios.post.mockResolvedValue({ data: { id: 'call-1' } });

      await service.createOutboundCall(body);

      expect(mockedAxios.post.mock.calls[0][2]).toMatchObject({
        timeout: 30000,
      });
    });

    it('logs only the last 4 digits of a number quoted in a VAPI error', async () => {
      mockedAxios.post.mockRejectedValue({
        isAxiosError: true,
        message: 'Request failed with status code 400',
        response: {
          status: 400,
          data: {
            message:
              "Couldn't Create Twilio Call. 'To' +15555550101 is invalid",
          },
        },
      });

      await expect(service.createOutboundCall(body)).rejects.toMatchObject({
        statusCode: 400,
      });
      const logged = JSON.stringify((logger.error as jest.Mock).mock.calls);
      expect(logged).toContain('…0101');
      expect(logged).not.toContain('5555550101');
    });
  });
});
