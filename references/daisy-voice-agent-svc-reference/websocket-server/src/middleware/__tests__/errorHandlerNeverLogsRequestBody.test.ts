/* global afterAll, beforeAll, describe, expect, it, jest */
import { globalErrorHandler } from '@/middleware/errorHandler';
import { captureEverythingLogged } from '@/test/mocks/captureEverythingLogged';
import { AxiosError } from 'axios';
import type { Request, Response } from 'express';
import { Server } from 'http';
import { AddressInfo } from 'net';

const PAN = '4242 4242 4242 4242';
const SECRET = 'FAKE-SECRET-do-not-log';
// Part of the card, a body key or the secret is enough to fail: V8's JSON error
// message quotes about ten characters of the text it could not parse.
const LEAK = /4242[\s-]?4|FAKE-SECRET|pan=|api_secret/;

function unhandledErrorEntries(lines: string[]) {
  return lines.flatMap((line) => {
    try {
      const entry = JSON.parse(line);
      return entry.message === 'Unhandled error' ? [entry] : [];
    } catch {
      return [];
    }
  });
}

describe('a request body the parser rejects, over HTTP', () => {
  let server: Server;
  let baseUrl: string;

  async function post(path: string, contentType: string, body: string) {
    const logs = captureEverythingLogged();
    try {
      const response = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': contentType },
        body,
      });
      return {
        status: response.status,
        body: await response.json(),
        logged: logs.lines.join('\n'),
        entries: unhandledErrorEntries(logs.lines),
      };
    } finally {
      logs.restore();
    }
  }

  beforeAll(async () => {
    const { default: app } = await import('@/app');
    server = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it.each([
    {
      name: 'malformed JSON on the Shift4 card route',
      path: '/daisy/shift4/card-token',
      contentType: 'application/json',
      body: `pan=${PAN}&cvv=737&api_secret=${SECRET}`,
      error: { name: 'SyntaxError', type: 'entity.parse.failed', status: 400 },
    },
    {
      name: 'malformed JSON on the ResNexus card route',
      path: '/daisy/reservation/card',
      contentType: 'application/json',
      body: `{"api_secret":"${SECRET}","pan":"${PAN}","cvv":}`,
      error: { name: 'SyntaxError', type: 'entity.parse.failed', status: 400 },
    },
    {
      name: 'malformed JSON on a normal route',
      path: '/daisy/reservation',
      contentType: 'application/json',
      body: `{"api_secret":"${SECRET}","customer_name":"Ada Lovelace","pan":"${PAN}"`,
      error: { name: 'SyntaxError', type: 'entity.parse.failed', status: 400 },
    },
    {
      name: 'a body over the size limit',
      path: '/daisy/reservation',
      contentType: 'application/x-www-form-urlencoded',
      body: `pan=${PAN}&api_secret=${SECRET}&pad=${'x'.repeat(101 * 1024)}`,
      error: {
        name: 'PayloadTooLargeError',
        type: 'entity.too.large',
        status: 413,
      },
    },
    {
      name: 'a body in an unsupported charset',
      path: '/daisy/reservation',
      contentType: 'application/json; charset=klingon',
      body: `{"api_secret":"${SECRET}","pan":"${PAN}"}`,
      error: {
        name: 'UnsupportedMediaTypeError',
        type: 'charset.unsupported',
        status: 415,
      },
    },
  ])(
    'logs only the error type and request metadata for $name',
    async ({ path, contentType, body, error }) => {
      const result = await post(`${path}?token=${SECRET}`, contentType, body);

      expect(result.status).toBe(500);
      expect(result.body).toEqual({
        message: 'Internal Server Error',
        statusCode: 500,
        stack: expect.any(String),
      });
      expect(result.entries).toEqual([
        {
          level: 'error',
          message: 'Unhandled error',
          timestamp: expect.any(String),
          context: { caller: expect.any(String) },
          error,
          method: 'POST',
          path,
          contentType,
          contentLength: String(Buffer.byteLength(body)),
        },
      ]);
      expect(result.logged).not.toMatch(LEAK);
    },
  );
});

describe('an error a route did not handle', () => {
  function handle(err: unknown) {
    const req = {
      method: 'POST',
      path: '/daisy/reservation',
      headers: {},
    } as Request;
    const res = { headersSent: false } as Response;
    res.status = jest.fn().mockReturnValue(res);
    res.json = jest.fn().mockReturnValue(res);
    const logs = captureEverythingLogged();
    try {
      globalErrorHandler(err, req, res, jest.fn());
    } finally {
      logs.restore();
    }
    return {
      logged: logs.lines.join('\n'),
      entries: unhandledErrorEntries(logs.lines),
    };
  }

  const httpClientDetails = {
    config: {
      url: 'https://pms.example/charge',
      headers: { Authorization: `Bearer ${SECRET}` },
      data: JSON.stringify({ pan: PAN }),
    },
    request: { headers: { Authorization: `Bearer ${SECRET}` } },
    response: {
      status: 401,
      headers: { 'set-cookie': [`session=${SECRET}`] },
      data: { echoed: PAN },
    },
  };

  it.each([
    [
      'an axios error',
      new AxiosError(
        'Request failed with status code 401',
        'ERR_BAD_REQUEST',
        httpClientDetails.config as never,
        httpClientDetails.request,
        httpClientDetails.response as never,
      ),
    ],
    [
      'an error that carries a request and response without being an axios error',
      Object.assign(new Error('Request failed with status code 401'), {
        code: 'ERR_BAD_REQUEST',
        ...httpClientDetails,
      }),
    ],
  ])(
    'logs the message, code and status of %s, not its headers or bodies',
    (_name, err) => {
      const { logged, entries } = handle(err);

      expect(entries).toHaveLength(1);
      expect(entries[0].error).toEqual({
        name: err.name,
        message: 'Request failed with status code 401',
        code: 'ERR_BAD_REQUEST',
        status: 401,
        stack: err.stack,
      });
      expect(logged).not.toMatch(LEAK);
      expect(logged).not.toMatch(/Bearer|set-cookie|pms\.example/);
    },
  );

  it('logs only the name of a JSON error from outside the body parser, whose message quotes what it parsed', () => {
    let err: unknown;
    try {
      JSON.parse(`pan=${PAN}&api_secret=${SECRET}`);
    } catch (parseError) {
      err = parseError;
    }

    const { logged, entries } = handle(err);

    expect(entries).toHaveLength(1);
    expect(entries[0].error).toEqual({ name: 'SyntaxError' });
    expect(logged).not.toMatch(LEAK);
  });

  it('logs the message and stack of an ordinary error', () => {
    const err = new Error('kaboom');

    const { entries } = handle(err);

    expect(entries).toHaveLength(1);
    expect(entries[0].error).toEqual({
      name: 'Error',
      message: 'kaboom',
      stack: expect.stringMatching(/^Error: kaboom\n\s+at /),
    });
  });
});
