/* global afterAll, beforeAll, beforeEach, describe, expect, it, jest, RequestInit, Response */
import { __for_testing as jwksTesting } from '@/auth/auth-core/internal/validate-jwt-with-cached-jwks';
import { smsEvents } from '@/events/smsEvents';
import smsNotificationService from '@/services/notification/smsNotificationService';
import { bindTestDatabaseKnex } from '@/test/db/bindTestDatabase';
import { createPgMemTestContext } from '@/test/db/createPgMemTestContext';
import { KpiStat, logKpi } from '@/utils/kpiLogger';
import logger from '@/utils/logger';
import { Server } from 'http';
import { Knex } from 'knex';
import { AddressInfo } from 'net';
import { createSign, generateKeyPairSync } from 'node:crypto';

jest.mock('@/utils/logger', () => ({
  __esModule: true,
  default: {
    error: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.mock('@/utils/kpiLogger', () => ({
  ...jest.requireActual('@/utils/kpiLogger'),
  logKpi: jest.fn(),
}));

const mockedLogKpi = logKpi as jest.MockedFunction<typeof logKpi>;
const mockedLogger = logger as jest.Mocked<typeof logger>;

const HOTEL_A = 'a0000000-0000-4000-8000-000000000001';
const HOTEL_B = 'b0000000-0000-4000-8000-000000000002';
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SMS_A = id(1);
const SMS_A_ENDED = id(2);
const CHAT_A = id(3);
const CALL_A = id(4);
const SMS_B = id(5);
const GUEST_NUMBER = '15550001';
const TEXT = 'Your room is ready from 2 PM';

const KID = 'guest-messages-test-kid';
const coreKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const JWKS = {
  keys: [
    {
      ...(coreKeys.publicKey.export({ format: 'jwk' }) as object),
      kid: KID,
      alg: 'RS256',
      use: 'sig',
    },
  ],
};

const b64 = (value: string) => Buffer.from(value).toString('base64url');

/** A core user-context JWT for one business entity, as core's api-key redeem signs it. */
function coreToken(args: {
  hotelId: string;
  permissions: string[];
  email?: string;
}): string {
  const now = Math.floor(Date.now() / 1000);
  const head = b64(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: KID }));
  const body = b64(
    JSON.stringify({
      tokenType: 'user-context',
      sub: 'automation-user',
      email: args.email ?? 'api-key-1@automation.dextr.ai',
      permissions: args.permissions,
      businessEnts: [
        {
          id: `be-${args.hotelId}`,
          slug: `hotel-${args.hotelId.slice(0, 1)}`,
          role: 'user',
          permissions: [],
          data: {},
          crossData: {},
          serviceRefs: { daisyId: args.hotelId },
        },
      ],
      iat: now,
      exp: now + 600,
    }),
  );
  const signer = createSign('RSA-SHA256');
  signer.update(`${head}.${body}`);
  signer.end();
  return `${head}.${body}.${signer.sign(coreKeys.privateKey).toString('base64url')}`;
}

const SENDER_TOKEN = coreToken({
  hotelId: HOTEL_A,
  permissions: ['conversations:send'],
});
const READER_TOKEN = coreToken({ hotelId: HOTEL_A, permissions: [] });

async function seed(knex: Knex): Promise<void> {
  const now = new Date('2026-11-20T00:00:00Z');
  await knex('hotels').insert([
    {
      id: HOTEL_A,
      name: 'The Windmoor',
      business_id: 1001,
      sms_number: '+18285550100',
      created_at: now,
      updated_at: now,
    },
    {
      id: HOTEL_B,
      name: 'Hotel B',
      business_id: 1002,
      created_at: now,
      updated_at: now,
    },
  ]);
  const session = (
    sessionId: string,
    hotelId: string,
    type: string,
    status = 'in-progress',
  ) => ({
    id: sessionId,
    hotel_id: hotelId,
    session_type: type,
    session_status: status,
    caller_phone_number: GUEST_NUMBER,
    assistant_phone_number: '18285550100',
    created_at: now,
    updated_at: now,
  });
  await knex('sessions').insert([
    session(SMS_A, HOTEL_A, 'SMS'),
    session(SMS_A_ENDED, HOTEL_A, 'SMS', 'ended'),
    session(CHAT_A, HOTEL_A, 'CHAT'),
    session(CALL_A, HOTEL_A, 'CALL'),
    session(SMS_B, HOTEL_B, 'SMS'),
  ]);
  await knex('conversations').insert(
    [SMS_A, SMS_A_ENDED, CHAT_A, SMS_B].map((sessionId, index) => ({
      id: id(100 + index),
      conversation_session_id: sessionId,
      hotel_id: sessionId === SMS_B ? HOTEL_B : HOTEL_A,
      phone_number: GUEST_NUMBER,
      started_at: now,
    })),
  );
}

describe('guest messages route (POST /api/guest-conversations/:id/messages, core JWT)', () => {
  let knex: Knex;
  let teardownDb: (() => Promise<void>) | undefined;
  let unbindDb: (() => void) | undefined;
  let server: Server | undefined;
  let baseUrl: string;
  let sendSms: jest.SpyInstance;

  async function post(
    conversationId: string,
    body: unknown,
    options: {
      token?: string | null;
      headers?: Record<string, string>;
      query?: string;
    } = {},
  ) {
    const token = options.token === undefined ? SENDER_TOKEN : options.token;
    const init: RequestInit = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Request-Id': 'req-test',
        ...(token !== null ? { Authorization: `Bearer ${token}` } : {}),
        ...options.headers,
      },
      body: JSON.stringify(body),
    };
    const response = await fetch(
      `${baseUrl}/api/guest-conversations/${conversationId}/messages${options.query ?? ''}`,
      init,
    );
    const text = await response.text();
    let parsed: any = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // keep text
    }
    return { status: response.status, headers: response.headers, body: parsed };
  }

  beforeAll(async () => {
    jwksTesting.clearJwksCache();
    jest
      .spyOn(jwksTesting.jwksHttp, 'fetchJwksHttp')
      .mockImplementation(
        async () =>
          ({ ok: true, status: 200, json: async () => JWKS }) as Response,
      );
    // The SMS provider and the sms:sent fan-out (history, Telegram, n8n) are external side effects.
    sendSms = jest
      .spyOn(smsNotificationService, 'sendMessage')
      .mockResolvedValue(undefined as never);
    jest
      .spyOn(smsEvents, 'emitSmsSentAndAwait')
      .mockResolvedValue(undefined as never);
    ({ knex, teardown: teardownDb } = await createPgMemTestContext({
      seedHotel: false,
    }));
    await seed(knex);
    unbindDb = bindTestDatabaseKnex(knex);
    const { default: app } = await import('@/app');
    server = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 30_000);

  afterAll(async () => {
    const started = server;
    try {
      if (started) await new Promise((resolve) => started.close(resolve));
    } finally {
      unbindDb?.();
      await teardownDb?.();
      jest.restoreAllMocks();
      jwksTesting.clearJwksCache();
    }
  });

  beforeEach(async () => {
    sendSms.mockClear();
    mockedLogKpi.mockClear();
    Object.values(mockedLogger).forEach((fn) => (fn as jest.Mock).mockClear());
  });

  it('sends the reply from the hotel number, with the manager prefix', async () => {
    const response = await post(SMS_A, { text: TEXT });

    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.body).toEqual({
      data: {
        conversation_id: SMS_A,
        channel: 'sms',
        text: `Response from the manager at The Windmoor: ${TEXT}`,
        sent_at: expect.any(String),
      },
    });
    expect(sendSms).toHaveBeenCalledTimes(1);
    expect(sendSms).toHaveBeenCalledWith(
      expect.objectContaining({
        recipient: GUEST_NUMBER,
        content: expect.objectContaining({
          message: `Response from the manager at The Windmoor: ${TEXT}`,
          from: '+18285550100',
        }),
      }),
    );
    // Danny keeps answering the thread, like a dashboard reply.
    const thread = await knex('sessions').where({ id: SMS_A }).first();
    expect(thread.chat_routing_mode).toBe('AI');
    expect(mockedLogKpi).toHaveBeenCalledWith(
      expect.objectContaining({
        stat: KpiStat.GuestMessageSent,
        clientId: HOTEL_A,
      }),
    );
    // Logs say who sent where, never the text or the guest's number.
    const ourLogs = JSON.stringify(
      [...mockedLogger.info.mock.calls, ...mockedLogger.warn.mock.calls].filter(
        (call) => String(call[0]).startsWith('guestMessages.send'),
      ),
    );
    expect(ourLogs).toContain('api-key-1@automation.dextr.ai');
    expect(ourLogs).not.toContain(TEXT);
    expect(ourLogs).not.toContain(GUEST_NUMBER);
  });

  it('dry_run=true answers 200 with the exact text and sends nothing', async () => {
    const response = await post(
      SMS_A,
      { text: TEXT },
      { query: '?dry_run=true' },
    );
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      data: {
        dry_run: true,
        conversation_id: SMS_A,
        channel: 'sms',
        text: `Response from the manager at The Windmoor: ${TEXT}`,
      },
    });
    expect(sendSms).not.toHaveBeenCalled();
  });

  it('a key without conversations:send is refused (403) and nothing is sent', async () => {
    const response = await post(SMS_A, { text: TEXT }, { token: READER_TOKEN });
    expect(response.status).toBe(403);
    expect(response.body).toEqual({
      error: {
        code: 'forbidden',
        message:
          'This API key can only read. Ask Dextr to allow it to send messages',
      },
    });
    expect(sendSms).not.toHaveBeenCalled();
  });

  it('needs a core token (401 without one)', async () => {
    const response = await post(SMS_A, { text: TEXT }, { token: null });
    expect(response.status).toBe(401);
    expect(sendSms).not.toHaveBeenCalled();
  });

  it.each([
    ['another hotel conversation', SMS_B, 404, 'not_found'],
    ['a call', CALL_A, 404, 'not_found'],
    ['an unknown conversation', id(99), 404, 'not_found'],
    ['a web chat', CHAT_A, 422, 'channel_not_supported'],
    ['an ended conversation', SMS_A_ENDED, 409, 'conversation_closed'],
  ])('refuses %s', async (_label, conversationId, status, code) => {
    const response = await post(conversationId, { text: TEXT });
    expect(response.status).toBe(status);
    expect(response.body.error.code).toBe(code);
    expect(sendSms).not.toHaveBeenCalled();
  });

  it.each([
    ['no text', {}],
    ['empty text', { text: '  ' }],
    ['too long', { text: 'x'.repeat(3201) }],
  ])('400 for %s', async (_label, body) => {
    const response = await post(SMS_A, body);
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('invalid_request');
  });

  it('400 for a bad dry_run', async () => {
    expect(
      (await post(SMS_A, { text: TEXT }, { query: '?dry_run=yes' })).status,
    ).toBe(400);
  });

  it('only POST is allowed; other paths are 404', async () => {
    const get = await fetch(
      `${baseUrl}/api/guest-conversations/${SMS_A}/messages`,
      {
        headers: { Authorization: `Bearer ${SENDER_TOKEN}` },
      },
    );
    expect(get.status).toBe(405);
    expect(get.headers.get('allow')).toBe('POST');
    const other = await fetch(`${baseUrl}/api/guest-conversations/${SMS_A}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${SENDER_TOKEN}` },
    });
    expect(other.status).toBe(404);
  });
});
