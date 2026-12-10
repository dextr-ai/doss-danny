/* global beforeEach, describe, expect, it, jest */
import type { Request, Response } from 'express';
import type { VapiWebhookService } from '../../../services/vapi/webhook/vapi.webhook.service';
import { VapiWebhookController } from '../vapi.webhook.controller';

jest.mock('../../../utils/logger', () => ({
  __esModule: true,
  default: {
    error: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
  },
}));

// Minimal Express req/res doubles. res.status/json are chainable and record calls.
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

function createRequest(body: unknown) {
  return { body, headers: { 'x-vapi-secret': 'token' } } as unknown as Request;
}

describe('VapiWebhookController', () => {
  const mockWebhookService = {
    handleWebhookEvent: jest.fn(),
  };

  let controller: VapiWebhookController;
  let res: ReturnType<typeof createResponse>;

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new VapiWebhookController(
      mockWebhookService as unknown as VapiWebhookService,
    );
    res = createResponse();
  });

  it('answers { received: true } for an event without a reply of its own', async () => {
    mockWebhookService.handleWebhookEvent.mockResolvedValue(undefined);

    await controller.handleWebhook(
      createRequest({ message: { type: 'status-update' } }),
      res,
    );

    expect(mockWebhookService.handleWebhookEvent).toHaveBeenCalledWith(
      { message: { type: 'status-update' } },
      'token',
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ received: true });
  });

  it('answers tool-calls with the tool results', async () => {
    const results = {
      results: [
        {
          name: 'transferToNamedStaff_gather_prod',
          toolCallId: 'tc-1',
          result: 'Transferring the caller to Heather now.',
        },
      ],
    };
    mockWebhookService.handleWebhookEvent.mockResolvedValue(results);

    await controller.handleWebhook(
      createRequest({ message: { type: 'tool-calls' } }),
      res,
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual(results);
  });

  it('answers 500 when the service throws', async () => {
    mockWebhookService.handleWebhookEvent.mockRejectedValue(new Error('boom'));

    await controller.handleWebhook(createRequest({ message: {} }), res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error: 'Error processing Vapi webhook event' });
  });
});
