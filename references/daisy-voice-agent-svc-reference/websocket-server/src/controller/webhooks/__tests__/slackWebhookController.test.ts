import { SlackWebhookController } from '@/controller/webhooks/slackWebhookController';
import { SlackWebhookService } from '@/services/slack/slackWebhookService';
import { NextFunction, Request, Response } from 'express';
import { createHmac } from 'node:crypto';

const SECRET = 'signing-secret';

function sign(body: string, timestamp = Math.floor(Date.now() / 1000)) {
  const signature = `v0=${createHmac('sha256', SECRET)
    .update(`v0:${timestamp}:${body}`)
    .digest('hex')}`;
  return {
    'x-slack-request-timestamp': String(timestamp),
    'x-slack-signature': signature,
  };
}

function createRequest(
  body: string,
  options: { headers?: Record<string, string>; signed?: boolean } = {},
) {
  const headers: Record<string, string> = {
    ...(options.signed === false ? {} : sign(body)),
    ...options.headers,
  };
  return {
    body: Buffer.from(body),
    headers,
    header: (name: string) => headers[name.toLowerCase()],
  } as unknown as Request;
}

function createResponse() {
  const res = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
    send: jest.fn().mockReturnThis(),
  };
  return res as unknown as Response & typeof res;
}

function createHarness(options: { configured?: boolean } = {}) {
  const service = {
    handleEvent: jest.fn().mockResolvedValue(undefined),
    handleInteraction: jest.fn().mockResolvedValue(undefined),
  };
  const controller = new SlackWebhookController(
    () => service as unknown as SlackWebhookService,
    () => options.configured ?? true,
    () => SECRET,
  );
  return { controller, service };
}

const EVENT = {
  type: 'event_callback',
  team_id: 'T1',
  event: { type: 'message' },
};

describe('SlackWebhookController.handleEvents', () => {
  it('rejects a request with a bad signature', async () => {
    const { controller, service } = createHarness();
    const res = createResponse();

    await controller.handleEvents(
      createRequest(JSON.stringify(EVENT), { signed: false }),
      res,
    );

    expect(res.status).toHaveBeenCalledWith(401);
    expect(service.handleEvent).not.toHaveBeenCalled();
  });

  it('rejects a body that was changed after signing', async () => {
    const { controller, service } = createHarness();
    const res = createResponse();
    const headers = sign(JSON.stringify(EVENT));

    await controller.handleEvents(
      createRequest(JSON.stringify({ ...EVENT, team_id: 'T2' }), { headers }),
      res,
    );

    expect(res.status).toHaveBeenCalledWith(401);
    expect(service.handleEvent).not.toHaveBeenCalled();
  });

  it('answers the url_verification challenge', async () => {
    const { controller, service } = createHarness();
    const res = createResponse();

    await controller.handleEvents(
      createRequest(
        JSON.stringify({ type: 'url_verification', challenge: 'abc' }),
      ),
      res,
    );

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ challenge: 'abc' });
    expect(service.handleEvent).not.toHaveBeenCalled();
  });

  it('answers 200 before the event has been handled', async () => {
    const { controller, service } = createHarness();
    let finish: () => void = () => {};
    service.handleEvent.mockReturnValue(new Promise<void>((r) => (finish = r)));
    const res = createResponse();

    await controller.handleEvents(createRequest(JSON.stringify(EVENT)), res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(service.handleEvent).toHaveBeenCalledWith(EVENT);
    finish();
  });

  it('does not fail the request when handling the event throws', async () => {
    const { controller, service } = createHarness();
    service.handleEvent.mockRejectedValue(new Error('boom'));
    const res = createResponse();

    await controller.handleEvents(createRequest(JSON.stringify(EVENT)), res);
    await new Promise((resolve) => setImmediate(resolve));

    expect(res.status).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('acknowledges a Slack retry without handling it again', async () => {
    const { controller, service } = createHarness();
    const res = createResponse();

    await controller.handleEvents(
      createRequest(JSON.stringify(EVENT), {
        headers: { 'x-slack-retry-num': '1' },
      }),
      res,
    );

    expect(res.status).toHaveBeenCalledWith(200);
    expect(service.handleEvent).not.toHaveBeenCalled();
  });

  it('answers 400 for a signed body that is not JSON', async () => {
    const { controller } = createHarness();
    const res = createResponse();

    await controller.handleEvents(createRequest('not json'), res);

    expect(res.status).toHaveBeenCalledWith(400);
  });
});

describe('SlackWebhookController.handleInteractions', () => {
  const PAYLOAD = { type: 'block_actions', actions: [{ value: 'mgr_send' }] };

  it('reads the form-encoded payload and acknowledges first', async () => {
    const { controller, service } = createHarness();
    const res = createResponse();
    const body = new URLSearchParams({
      payload: JSON.stringify(PAYLOAD),
    }).toString();

    await controller.handleInteractions(createRequest(body), res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(service.handleInteraction).toHaveBeenCalledWith(PAYLOAD);
  });

  it('rejects an unsigned interaction and a body without payload', async () => {
    const { controller, service } = createHarness();
    const body = new URLSearchParams({
      payload: JSON.stringify(PAYLOAD),
    }).toString();

    const unsigned = createResponse();
    await controller.handleInteractions(
      createRequest(body, { signed: false }),
      unsigned,
    );
    expect(unsigned.status).toHaveBeenCalledWith(401);

    const empty = createResponse();
    await controller.handleInteractions(createRequest('other=1'), empty);
    expect(empty.status).toHaveBeenCalledWith(400);

    expect(service.handleInteraction).not.toHaveBeenCalled();
  });
});

describe('SlackWebhookController.requireConfigured', () => {
  it('answers 503 when the signing secret is missing and passes otherwise', () => {
    const missing = createHarness({ configured: false });
    const res = createResponse();
    const next = jest.fn() as NextFunction;
    missing.controller.requireConfigured({} as Request, res, next);
    expect(res.status).toHaveBeenCalledWith(503);
    expect(next).not.toHaveBeenCalled();

    const ready = createHarness();
    ready.controller.requireConfigured({} as Request, createResponse(), next);
    expect(next).toHaveBeenCalledTimes(1);
  });
});
