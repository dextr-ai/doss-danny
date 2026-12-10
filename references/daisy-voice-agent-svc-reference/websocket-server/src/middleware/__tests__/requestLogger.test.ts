/* global beforeEach, describe, expect, it, jest */
const mockLoggerInfo = jest.fn();

jest.mock('@/utils/logger', () => ({
  __esModule: true,
  default: {
    info: (...args: unknown[]) => mockLoggerInfo(...args),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

import { neverLogBodies, requestLogger } from '@/middleware/requestLogger';
import express, { NextFunction, Request, Response } from 'express';

const PAN = '4111111111111111';

/** A request with Express's own `path` getter, so the pathname is the one Express routes on. */
function fakeRequest(
  url: string,
  method: string,
  body: unknown,
  query: Record<string, unknown> = {},
): Request {
  return Object.defineProperty(
    { url, method, query, body },
    'path',
    Object.getOwnPropertyDescriptor(express.request, 'path')!,
  ) as unknown as Request;
}

function runMiddleware(url: string, body: unknown) {
  const req = fakeRequest(url, 'POST', body);
  const res = {
    json: jest.fn(),
    send: jest.fn(),
    on: jest.fn(),
  } as unknown as Response;

  requestLogger(req, res, jest.fn() as unknown as NextFunction);
}

/**
 * Runs a whole exchange: the request is logged, the handler answers with res.json, then finish fires.
 * `route` stands for what Express runs between the logger and the handler.
 */
function runExchange(
  url: string,
  requestBody: unknown,
  responseBody: unknown,
  route: (req: Request, res: Response) => void = () => {},
  query: Record<string, unknown> = {},
) {
  const listeners: Record<string, () => void> = {};
  const req = fakeRequest(url, 'GET', requestBody, query);
  const res = {
    statusCode: 200,
    json: jest.fn(),
    send: jest.fn(),
    on: jest.fn((event: string, listener: () => void) => {
      listeners[event] = listener;
    }),
  } as unknown as Response;

  requestLogger(req, res, jest.fn() as unknown as NextFunction);
  route(req, res);
  res.json(responseBody);
  listeners.finish();

  const [incoming, outgoing] = mockLoggerInfo.mock.calls;
  return { incoming: incoming[1], outgoing: outgoing[1] };
}

describe('requestLogger', () => {
  beforeEach(() => mockLoggerInfo.mockReset());

  it.each([
    '/api/guest-logs/calls?from=2026-11-01',
    '/api/guest-logs/conversations/00000000-0000-4000-8000-000000000001',
    '/API/Guest-Logs/calls',
    '/api/guest-logs',
    '/api/guest-logs?from=2026-11-01',
    // Spellings Express routes to the same handlers: an absolute-form target, a mount point
    // ending in an extra slash, a fragment, and a backslash that the URL parser turns into a slash.
    'http://daisy.internal/api/guest-logs/calls',
    'HTTPS://daisy.internal:8081/API/Guest-Logs/calls?from=2026-11-01',
    '/api//guest-logs/calls',
    '/api/guest-logs//calls',
    '/api/guest-logs/calls#top',
    '/api/guest-logs\\/calls#top',
  ])(
    'redacts the request and response bodies of the guest logs endpoints (%s)',
    (url) => {
      const { incoming, outgoing } = runExchange(
        url,
        { note: 'Ada Lovelace' },
        {
          data: [
            {
              caller_phone_number: '+13605550142',
              summary: 'Ada Lovelace called',
            },
          ],
        },
      );

      expect(incoming.body).toBe('[REDACTED]');
      expect(outgoing).toEqual(
        expect.objectContaining({
          method: 'GET',
          url,
          statusCode: 200,
          responseTime: expect.any(Number),
          body: '[REDACTED]',
        }),
      );
      expect(JSON.stringify(mockLoggerInfo.mock.calls)).not.toMatch(
        /Lovelace|3605550142/,
      );
    },
  );

  it.each([
    '/api/guest-logsx/calls',
    '/api/guest-logs-v2/calls',
    '/v2/api/guest-logs/calls',
    'http://daisy.internal/v2/api/guest-logs/calls',
    '/reservations/lookup?next=/api/guest-logs/calls',
  ])(
    'still logs the bodies of %s, which is not the guest logs endpoints',
    (url) => {
      const { incoming, outgoing } = runExchange(
        url,
        { lookup: 'request-side' },
        { ok: 'response-side' },
      );

      expect(incoming.body).toContain('request-side');
      expect(outgoing.body).toContain('response-side');
    },
  );

  it('never logs the response body of a router that mounts neverLogBodies, whatever the URL', () => {
    const { incoming, outgoing } = runExchange(
      '/some/alias/of/the/guest/logs',
      { lookup: 'request-side' },
      { data: [{ caller_phone_number: '+13605550142' }] },
      (req, res) => neverLogBodies(req, res, jest.fn()),
    );

    // The request is logged before any router runs, so only the path patterns cover it.
    expect(incoming.body).toContain('request-side');
    expect(outgoing.body).toBe('[REDACTED]');
    expect(JSON.stringify(mockLoggerInfo.mock.calls)).not.toContain(
      '3605550142',
    );
  });

  it.each([
    'http://daisy.internal/daisy/shift4/card-token',
    '/daisy/shift4\\card-token#pay',
  ])('redacts a card body however the target is spelled (%s)', (url) => {
    runMiddleware(url, { pan: PAN });

    expect(mockLoggerInfo.mock.calls[0][1].body).toBe('[REDACTED]');
    expect(JSON.stringify(mockLoggerInfo.mock.calls)).not.toContain(PAN);
  });

  it('redacts the body of the Opera card endpoint', () => {
    runMiddleware('/opera/card-token', {
      reservation_review_id: 'REV-1',
      pan: PAN,
      expiryDate: '2612',
    });

    expect(mockLoggerInfo.mock.calls[0][1].body).toBe('[REDACTED]');
    expect(JSON.stringify(mockLoggerInfo.mock.calls)).not.toContain(PAN);
  });

  it('redacts the body of the ResNexus card endpoint', () => {
    runMiddleware('/daisy/reservation/card', {
      reservation_review_id: 'REV-1',
      pan: PAN,
      cvv: '737',
      expiry_month: 12,
      expiry_year: 2030,
    });

    expect(mockLoggerInfo.mock.calls[0][1].body).toBe('[REDACTED]');
    expect(JSON.stringify(mockLoggerInfo.mock.calls)).not.toContain(PAN);
  });

  it('redacts regardless of path casing', () => {
    runMiddleware('/daisy/Opera/Card-Token', { pan: PAN });

    expect(mockLoggerInfo.mock.calls[0][1].body).toBe('[REDACTED]');
    expect(JSON.stringify(mockLoggerInfo.mock.calls)).not.toContain(PAN);
  });

  it.each(['/user/password', '/user/password/', '/User//Password'])(
    'redacts the new password sent to %s',
    (url) => {
      runMiddleware(url, {
        username: 'frontdesk@hotel.com',
        newPassword: 'n3w-Pass',
      });

      expect(mockLoggerInfo.mock.calls[0][1].body).toBe('[REDACTED]');
      expect(JSON.stringify(mockLoggerInfo.mock.calls)).not.toContain(
        'n3w-Pass',
      );
    },
  );

  it.each(['/auth/login', '/auth/signup', '/user', '/user/abc-123'])(
    'redacts the password sent to %s',
    (url) => {
      runMiddleware(url, {
        username: 'frontdesk@hotel.com',
        password: 'S3cret!',
      });

      expect(mockLoggerInfo.mock.calls[0][1].body).toBe('[REDACTED]');
      expect(JSON.stringify(mockLoggerInfo.mock.calls)).not.toContain(
        'S3cret!',
      );
    },
  );

  it.each([
    '/api/hotel/59ab040b-1111-2222-3333-444455556666/configuration',
    '/api/hotel/59ab040b-1111-2222-3333-444455556666/configuration/',
    '/API//Hotel/59ab040b/Configuration',
  ])("redacts the hotel's Twilio credentials sent to %s", (url) => {
    runMiddleware(url, {
      twilio_configuration: {
        twilioAccountSid: 'AC-test-sid',
        twilioAuthToken: 'twilio-auth-token',
      },
    });

    expect(mockLoggerInfo.mock.calls[0][1].body).toBe('[REDACTED]');
    expect(JSON.stringify(mockLoggerInfo.mock.calls)).not.toContain(
      'twilio-auth-token',
    );
  });

  it('still logs bodies for other routes', () => {
    runMiddleware('/reservations/lookup', {
      reservation_review_id: 'REV-1',
      transactionId: 'txn-1',
    });

    expect(mockLoggerInfo.mock.calls[0][1].body).toContain('txn-1');
  });

  it('redacts the body of the Mews card endpoint', () => {
    runMiddleware('/mews/card-token', { pan: PAN });

    expect(mockLoggerInfo.mock.calls[0][1].body).toBe('[REDACTED]');
    expect(JSON.stringify(mockLoggerInfo.mock.calls)).not.toContain(PAN);
  });

  it('redacts the body of the Cloudbeds card endpoint', () => {
    runMiddleware('/cloudbeds/card-token', { pan: PAN });

    expect(mockLoggerInfo.mock.calls[0][1].body).toBe('[REDACTED]');
    expect(JSON.stringify(mockLoggerInfo.mock.calls)).not.toContain(PAN);
  });

  it('redacts the body of the AuthorizeNet card endpoint', () => {
    runMiddleware('/authorizenet/card-token', { pan: PAN });

    expect(mockLoggerInfo.mock.calls[0][1].body).toBe('[REDACTED]');
    expect(JSON.stringify(mockLoggerInfo.mock.calls)).not.toContain(PAN);
  });

  it.each([
    '/daisy/guest-verification/send',
    '/daisy/guest-verification/check',
    '/daisy/guest-verification/send-door-code',
  ])('redacts the body of the text-code route %s', (url) => {
    runMiddleware(url, {
      verification_id: 'v-1',
      code: '482915',
      customer_name: 'Ada Lovelace',
    });

    expect(mockLoggerInfo.mock.calls[0][1].body).toBe('[REDACTED]');
    expect(JSON.stringify(mockLoggerInfo.mock.calls)).not.toMatch(
      /482915|Lovelace/,
    );
  });

  it.each([
    '/daisy/lockbox-code/by-name',
    '/daisy/Lockbox-Code/By-Name?attempt=2',
  ])('redacts the body of the lockbox-by-name route %s', (url) => {
    runMiddleware(url, {
      last_name: 'Lovelace',
      check_out_date: '2026-10-30',
      caller_first_name: 'Ada',
      caller_last_name: 'Byron',
    });

    expect(mockLoggerInfo.mock.calls[0][1].body).toBe('[REDACTED]');
    expect(JSON.stringify(mockLoggerInfo.mock.calls)).not.toMatch(
      /Lovelace|Byron|2026-10-30/,
    );
  });

  it('still logs the body of the lockbox route by phone or booking id, as before', () => {
    runMiddleware('/daisy/lockbox-code', { session_type: 'CALL' });

    expect(mockLoggerInfo.mock.calls[0][1].body).toContain('session_type');
  });

  it.each(['/daisy/reservation/note', '/daisy/reservation/guest-contact'])(
    'redacts the body of the guest update route %s',
    (url) => {
      runMiddleware(url, {
        booking_id: '6098484913491',
        customer_name: 'Ada Lovelace',
        note: 'Early check-in around noon',
        phone: '+13605550142',
        email: 'ada@new.example',
      });

      expect(mockLoggerInfo.mock.calls[0][1].body).toBe('[REDACTED]');
      expect(JSON.stringify(mockLoggerInfo.mock.calls)).not.toMatch(
        /Lovelace|noon|3605550142|ada@new/,
      );
    },
  );

  it('still logs the body of the reservation lookup, as before', () => {
    runMiddleware('/daisy/reservation', { action: 'lookup' });

    expect(mockLoggerInfo.mock.calls[0][1].body).toContain('lookup');
  });

  it("redacts the body of the emergency phone alert, which describes a guest's emergency", () => {
    runMiddleware('/daisy/escalation/emergency-phone-alert', {
      summary: 'Ada Lovelace has chest pain in room 12',
      session_type: 'CALL',
    });

    expect(mockLoggerInfo.mock.calls[0][1].body).toBe('[REDACTED]');
    expect(JSON.stringify(mockLoggerInfo.mock.calls)).not.toMatch(
      /Lovelace|chest/,
    );
  });

  it('redacts the URL token and the body of a Mews Integration webhook', () => {
    const urlToken = 'MEWS-URL-SECRET';
    const accessToken = 'MEWS-ACCESS-TOKEN';

    const { incoming, outgoing } = runExchange(
      `/webhooks/mews?Token=${urlToken}`,
      { Action: 'IntegrationCreated', Data: { AccessToken: accessToken } },
      { success: true },
      () => {},
      { Token: urlToken },
    );

    expect(incoming.body).toBe('[REDACTED]');
    expect(incoming.url).toBe('/webhooks/mews?Token=[REDACTED]');
    expect(incoming.params).toEqual({ Token: '[REDACTED]' });
    expect(outgoing.url).toBe('/webhooks/mews?Token=[REDACTED]');
    expect(JSON.stringify(mockLoggerInfo.mock.calls)).not.toMatch(
      /MEWS-URL-SECRET|MEWS-ACCESS-TOKEN/,
    );
  });

  it("redacts the token of an urgent alert's press-1 link", () => {
    const { incoming, outgoing } = runExchange(
      '/webhook/urgent-alert/alert-1/ack?token=ACK-SECRET',
      { Digits: '1' },
      '<Response/>',
      () => {},
      { token: 'ACK-SECRET' },
    );

    expect(incoming.url).toBe(
      '/webhook/urgent-alert/alert-1/ack?token=[REDACTED]',
    );
    expect(incoming.params).toEqual({ token: '[REDACTED]' });
    expect(outgoing.url).toBe(
      '/webhook/urgent-alert/alert-1/ack?token=[REDACTED]',
    );
    expect(JSON.stringify(mockLoggerInfo.mock.calls)).not.toMatch(/ACK-SECRET/);
  });

  it('still logs the body of a Mews General Webhook', () => {
    runMiddleware('/webhooks/mews', {
      EnterpriseId: 'ent-1',
      Events: [{ Discriminator: 'ServiceOrderUpdated' }],
    });

    expect(mockLoggerInfo.mock.calls[0][1].body).toContain(
      'ServiceOrderUpdated',
    );
  });
});
