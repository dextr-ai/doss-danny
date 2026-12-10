import type { Request, Response } from 'express';
import config from '../../../config';
import { MewsWebhookService } from '../../../mews/services/mewsWebhookService';
import type { SlackService } from '../../../services/slack/slackService';
import { MewsWebhookController } from '../mewsWebhookController';

jest.mock('../../../utils/logger', () => ({
  __esModule: true,
  default: {
    error: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
  },
}));

import logger from '../../../utils/logger';

const WEBHOOK_TOKEN = 'shared-secret-token';
const ACCESS_TOKEN = 'ACCESS-TOKEN-SECRET-VALUE';

function createResponse() {
  const res = {} as Response & { statusCode?: number; body?: unknown };
  res.status = jest.fn((code: number) => {
    res.statusCode = code;
    return res;
  }) as unknown as Response['status'];
  res.json = jest.fn((payload: unknown) => {
    res.body = payload;
    return res;
  }) as unknown as Response['json'];
  return res;
}

function createRequest(body: unknown, query: Record<string, unknown> = {}) {
  return { body, query } as unknown as Request;
}

function integrationPayload(overrides: Record<string, unknown> = {}) {
  return {
    Action: 'IntegrationCreated',
    Data: {
      Enterprise: { Id: 'ent-1', Name: 'Grand Mews Hotel' },
      Requestor: { Name: 'Jane Doe', Email: 'jane@hotel.com' },
      AccessToken: ACCESS_TOKEN,
      CreatedUtc: '2026-11-26T10:00:00Z',
      IsEnabled: true,
      Integration: { Id: 'int-9', Name: 'Dextr AI' },
      Service: { Id: 'svc-1', Name: 'Accommodation' },
      ...overrides,
    },
  };
}

describe('MewsWebhookController', () => {
  const slackService = { sendMessage: jest.fn() };
  const originalToken = config.MEWS_INTEGRATION_WEBHOOK_TOKEN;
  const originalSlackUrl = config.DEXTR_SLACK_WEBHOOK_URL;

  let controller: MewsWebhookController;
  let res: ReturnType<typeof createResponse>;

  const sentMessage = (): string =>
    slackService.sendMessage.mock.calls[0][0].content.message;

  const allLoggedText = (): string =>
    JSON.stringify(
      [logger.error, logger.warn, logger.info, logger.debug].flatMap(
        (fn) => (fn as jest.Mock).mock.calls,
      ),
    );

  beforeEach(() => {
    jest.clearAllMocks();
    config.MEWS_INTEGRATION_WEBHOOK_TOKEN = WEBHOOK_TOKEN;
    config.DEXTR_SLACK_WEBHOOK_URL = 'https://hooks.slack.test/dextr';
    slackService.sendMessage.mockResolvedValue(undefined);
    controller = new MewsWebhookController(
      new MewsWebhookService(slackService as unknown as SlackService),
    );
    res = createResponse();
  });

  afterAll(() => {
    config.MEWS_INTEGRATION_WEBHOOK_TOKEN = originalToken;
    config.DEXTR_SLACK_WEBHOOK_URL = originalSlackUrl;
  });

  describe('IntegrationCreated', () => {
    it('relays the payload to one Slack alert', async () => {
      await controller.handleWebhook(
        createRequest(integrationPayload(), { Token: WEBHOOK_TOKEN }),
        res,
      );

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.body).toMatchObject({ success: true });
      expect(slackService.sendMessage).toHaveBeenCalledTimes(1);
      expect(slackService.sendMessage.mock.calls[0][0].recipient).toBe(
        'https://hooks.slack.test/dextr',
      );
      const message = sentMessage();
      expect(message).toContain(':key: *Mews integration connected*');
      expect(message).toContain('Grand Mews Hotel');
      expect(message).toContain('Jane Doe, jane@hotel.com');
      expect(message).toContain('2026-11-26T10:00:00Z');
      expect(message).toContain('*Enterprise ID*   ent-1');
      expect(message).not.toContain('int-9');
      expect(message).not.toContain('Accommodation');
      expect(message).not.toContain('Enabled');
      expect(message).toContain(
        'Mews emails the token to our partner contact (devops@dextr.ai)',
      );
      expect(message).not.toContain('also emails');
      expect(message).not.toContain('<@');
      expect(message).not.toContain(ACCESS_TOKEN);
      expect(message).not.toContain(WEBHOOK_TOKEN);
    });

    it('still alerts when the enterprise is missing', async () => {
      await controller.handleWebhook(
        createRequest(integrationPayload({ Enterprise: {} }), {
          Token: WEBHOOK_TOKEN,
        }),
        res,
      );

      expect(res.status).toHaveBeenCalledWith(200);
      expect(sentMessage()).toContain('*Enterprise*      unknown');
      expect(sentMessage()).toContain('*Enterprise ID*   unknown');
    });

    it('handles a null requestor', async () => {
      await controller.handleWebhook(
        createRequest(integrationPayload({ Requestor: null }), {
          Token: WEBHOOK_TOKEN,
        }),
        res,
      );

      expect(res.status).toHaveBeenCalledWith(200);
      expect(sentMessage()).toContain('not provided');
    });

    it('neutralises Slack formatting in Mews-supplied strings', async () => {
      await controller.handleWebhook(
        createRequest(
          integrationPayload({
            Enterprise: {
              Id: 'ent-1',
              Name: '<!channel> `Evil` <https://evil.test|click>\n> *fake line*',
            },
            Requestor: {
              Name: '<!here>',
              Email: '<mailto:a@b.c|a@b.c>',
            },
          }),
          { Token: WEBHOOK_TOKEN },
        ),
        res,
      );

      const message = sentMessage();
      expect(message).not.toContain('<!channel>');
      expect(message).not.toContain('<!here>');
      expect(message).not.toContain('<https://evil.test');
      expect(message).not.toContain('<mailto:');
      expect(message).not.toContain('`Evil`');
      expect(message).toContain('!channel');
      expect(message.match(/<[^>]*>/g)).toBeNull();
      expect(message).not.toMatch(/^> \*fake line\*/m);
    });

    it('returns 500 when the Slack post fails so Mews retries', async () => {
      slackService.sendMessage.mockRejectedValue(
        new Error('Failed to post message to Slack: no_service'),
      );

      await controller.handleWebhook(
        createRequest(integrationPayload(), { Token: WEBHOOK_TOKEN }),
        res,
      );

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.body).toMatchObject({ success: false });
      expect(logger.error).toHaveBeenCalled();
      expect(allLoggedText()).not.toContain(ACCESS_TOKEN);
      expect(allLoggedText()).not.toContain(WEBHOOK_TOKEN);
    });

    it('never logs the access token or the URL token on success', async () => {
      await controller.handleWebhook(
        createRequest(integrationPayload(), { Token: WEBHOOK_TOKEN }),
        res,
      );

      expect(allLoggedText()).not.toContain(ACCESS_TOKEN);
      expect(allLoggedText()).not.toContain(WEBHOOK_TOKEN);
    });
  });

  describe('authentication', () => {
    it('returns 403 for a wrong token', async () => {
      await controller.handleWebhook(
        createRequest(integrationPayload(), { Token: 'wrong-token-value' }),
        res,
      );

      expect(res.status).toHaveBeenCalledWith(403);
      expect(slackService.sendMessage).not.toHaveBeenCalled();
    });

    it('returns 403 for a wrong token of a different length', async () => {
      await controller.handleWebhook(
        createRequest(integrationPayload(), { Token: 'x' }),
        res,
      );

      expect(res.status).toHaveBeenCalledWith(403);
      expect(slackService.sendMessage).not.toHaveBeenCalled();
    });

    it('returns 403 for a missing token', async () => {
      await controller.handleWebhook(createRequest(integrationPayload()), res);

      expect(res.status).toHaveBeenCalledWith(403);
      expect(slackService.sendMessage).not.toHaveBeenCalled();
    });

    it('returns 403 when the token is repeated in the query string', async () => {
      await controller.handleWebhook(
        createRequest(integrationPayload(), {
          Token: [WEBHOOK_TOKEN, WEBHOOK_TOKEN],
        }),
        res,
      );

      expect(res.status).toHaveBeenCalledWith(403);
    });

    it('returns 500 and logs when the token is not configured', async () => {
      config.MEWS_INTEGRATION_WEBHOOK_TOKEN = '';

      await controller.handleWebhook(
        createRequest(integrationPayload(), { Token: '' }),
        res,
      );

      expect(res.status).toHaveBeenCalledWith(500);
      expect(logger.error).toHaveBeenCalled();
      expect(slackService.sendMessage).not.toHaveBeenCalled();
    });
  });

  describe('other payloads', () => {
    it.each([
      'IntegrationEnabled',
      'IntegrationDisabled',
      'IntegrationCanceled',
      'IntegrationReinstated',
      'IntegrationDeleted',
      'IntegrationApiKeyCreated',
    ])('returns 200 and posts nothing for %s', async (Action) => {
      await controller.handleWebhook(
        createRequest(
          { ...integrationPayload(), Action },
          { Token: WEBHOOK_TOKEN },
        ),
        res,
      );

      expect(res.status).toHaveBeenCalledWith(200);
      expect(slackService.sendMessage).not.toHaveBeenCalled();
    });

    it('still returns the current response for a General Webhook payload', async () => {
      await controller.handleWebhook(
        createRequest({
          EnterpriseId: 'ent-1',
          IntegrationId: 'int-9',
          Events: [
            { Discriminator: 'ServiceOrderUpdated', Value: { Id: 'so-1' } },
          ],
        }),
        res,
      );

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.body).toEqual({
        success: true,
        message: 'Mews webhook events received but not processed yet',
      });
      expect(slackService.sendMessage).not.toHaveBeenCalled();
    });

    it('returns 200 with an ignored message for an unrecognised body', async () => {
      await controller.handleWebhook(createRequest({ foo: 'bar' }), res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.body).toMatchObject({
        success: true,
        message: expect.stringContaining('ignored'),
      });
      expect(slackService.sendMessage).not.toHaveBeenCalled();
    });
  });
});
