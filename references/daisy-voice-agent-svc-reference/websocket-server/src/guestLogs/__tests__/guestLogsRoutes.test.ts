/* global afterAll, beforeAll, beforeEach, describe, expect, it, jest, RequestInit, Response, setTimeout */
import { __for_testing as jwksTesting } from '@/auth/auth-core/internal/validate-jwt-with-cached-jwks';
import { GuestLogsRepository } from '@/repositories/GuestLogsRepository';
import { bindTestDatabaseKnex } from '@/test/db/bindTestDatabase';
import { createPgMemTestContext } from '@/test/db/createPgMemTestContext';
import { mockGeneratePresignedUrl } from '@/test/mocks/mockAws';
import { KpiStat, logKpi } from '@/utils/kpiLogger';
import logger from '@/utils/logger';
import { Server } from 'http';
import jwt from 'jsonwebtoken';
import { Knex } from 'knex';
import { AddressInfo, connect } from 'net';
import { createSign, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { inspect } from 'util';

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
const HOTEL_FOREIGN = 'c0000000-0000-4000-8000-000000000003';
const HOTEL_DELETED = 'd0000000-0000-4000-8000-000000000004';
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const CALL_A1 = id(1);
const CALL_A2 = id(2);
const CALL_B1 = id(3);
const CALL_FOREIGN = id(4);
const CALL_A_NOT_ENDED = id(5);
const SMS_A = id(6);
const CHAT_A = id(7);
const EMAIL_B = id(8);
const SMS_FOREIGN = id(9);
// Holds only the summary of CALL_A1, copied in by the voice webhook.
const SMS_SUMMARY_COPY_ONLY = id(10);
// The caller of CALL_B1 texting, with that call's summary copied in first.
const SMS_B_WITH_COPY = id(11);
// October calls and texts, outside the November ranges most tests read.
// Its upload to S3 failed, so the stored recording is Vapi's own private link.
const CALL_A_VAPI_PRIVATE = id(12);
const CALL_A_PUBLIC_LINK = id(13);
// Two real messages among blank ones and manager replies with no text.
const SMS_A_WITH_BLANKS = id(14);
const SMS_A_ONLY_BLANKS = id(15);
const SESSION_COUNT = 15;

// ---------- Core JWTs, as core's POST /api/auth/api-key/token signs them ----------

const KID = 'guest-logs-test-kid';
const coreKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const otherKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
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

function base64Url(value: Buffer | string): string {
  return Buffer.from(value).toString('base64url');
}

function signCoreJwt(
  claims: Record<string, unknown>,
  privateKey: KeyObject = coreKeys.privateKey,
): string {
  const head = base64Url(
    JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: KID }),
  );
  const body = base64Url(JSON.stringify(claims));
  const signer = createSign('RSA-SHA256');
  signer.update(`${head}.${body}`);
  signer.end();
  return `${head}.${body}.${base64Url(signer.sign(privateKey))}`;
}

/** One business entity per token, like core's api-key redeem; the Daisy id is in serviceRefs. */
function businessEnt(slug: string, serviceRefs: Record<string, string>) {
  return {
    id: `be-${slug}`,
    slug,
    role: 'user',
    permissions: [],
    data: { name: slug },
    crossData: {},
    serviceRefs,
  };
}

function coreToken(
  args: {
    businessEnts?: unknown[];
    permissions?: string[];
    expiresInSeconds?: number;
    privateKey?: KeyObject;
  } = {},
): string {
  const now = Math.floor(Date.now() / 1000);
  return signCoreJwt(
    {
      tokenType: 'user-context',
      sub: 'automation-user-1',
      email: 'api-key-1@automation.dextr.ai',
      permissions: args.permissions ?? [],
      businessEnts: args.businessEnts ?? [],
      iat: now,
      exp: now + (args.expiresInSeconds ?? 600),
    },
    args.privateKey,
  );
}

const tokenFor = (hotelId: string, slug: string) =>
  coreToken({ businessEnts: [businessEnt(slug, { daisyId: hotelId })] });

const TOKEN_A = tokenFor(HOTEL_A, 'hotel-a');
const TOKEN_B = tokenFor(HOTEL_B, 'hotel-b');

async function seed(knex: Knex): Promise<void> {
  const now = new Date('2026-11-01T00:00:00Z');
  await knex('hotels').insert(
    [
      [HOTEL_A, 'Hotel A', 'America/Chicago'],
      [HOTEL_B, 'Hotel B', null],
      [HOTEL_FOREIGN, 'Someone else', 'America/New_York'],
    ].map(([hotelId, name, timezone], index) => ({
      id: hotelId,
      name,
      timezone,
      business_id: 1000 + index,
      created_at: now,
      updated_at: now,
    })),
  );
  await knex('hotels').insert({
    id: HOTEL_DELETED,
    name: 'Closed hotel',
    business_id: 1999,
    created_at: now,
    updated_at: now,
    deleted_at: now,
  });

  const session = (
    sessionId: string,
    hotelId: string,
    type: string,
    createdAt: string,
    extra: Record<string, unknown> = {},
  ) => ({
    id: sessionId,
    hotel_id: hotelId,
    session_type: type,
    caller_phone_number: `1555${sessionId.slice(-4)}`,
    assistant_phone_number: `1888${hotelId.slice(0, 4)}`,
    created_at: new Date(createdAt),
    updated_at: new Date(createdAt),
    ...extra,
  });
  await knex('sessions').insert([
    session(CALL_A1, HOTEL_A, 'CALL', '2026-11-20T03:30:00Z', {
      metadata: JSON.stringify({ call_forwarded: true }),
    }),
    session(CALL_A2, HOTEL_A, 'CALL', '2026-11-20T15:00:00Z', {
      metadata: JSON.stringify({ call_forwarded: false }),
    }),
    session(CALL_B1, HOTEL_B, 'CALL', '2026-11-20T16:00:00Z'),
    session(CALL_FOREIGN, HOTEL_FOREIGN, 'CALL', '2026-11-20T17:00:00Z'),
    session(CALL_A_NOT_ENDED, HOTEL_A, 'CALL', '2026-11-20T18:00:00Z'),
    session(SMS_A, HOTEL_A, 'SMS', '2026-11-10T12:00:00Z', {
      last_messaged_at: new Date('2026-11-20T16:00:00Z'),
    }),
    session(CHAT_A, HOTEL_A, 'CHAT', '2026-11-21T12:00:00Z'),
    session(EMAIL_B, HOTEL_B, 'EMAIL', '2026-11-20T12:00:00Z', {
      caller_phone_number: 'thread-123',
    }),
    session(SMS_FOREIGN, HOTEL_FOREIGN, 'SMS', '2026-11-20T12:00:00Z'),
    session(SMS_SUMMARY_COPY_ONLY, HOTEL_A, 'SMS', '2026-11-20T03:33:00Z', {
      caller_phone_number: '15550001',
      last_messaged_at: new Date('2026-11-20T03:33:00Z'),
    }),
    session(SMS_B_WITH_COPY, HOTEL_B, 'SMS', '2026-11-20T16:05:00Z', {
      caller_phone_number: '15550003',
    }),
    session(CALL_A_VAPI_PRIVATE, HOTEL_A, 'CALL', '2026-10-05T10:00:00Z'),
    session(CALL_A_PUBLIC_LINK, HOTEL_A, 'CALL', '2026-10-05T11:00:00Z'),
    session(SMS_A_WITH_BLANKS, HOTEL_A, 'SMS', '2026-10-06T12:00:00Z'),
    session(SMS_A_ONLY_BLANKS, HOTEL_A, 'SMS', '2026-10-06T13:00:00Z'),
  ]);

  const conversation = (
    conversationId: string,
    sessionId: string,
    hotelId: string,
    startedAt: string,
    endedAt: string | null,
    extra: Record<string, unknown> = {},
  ) => ({
    id: conversationId,
    conversation_session_id: sessionId,
    hotel_id: hotelId,
    phone_number: '15550000',
    started_at: new Date(startedAt),
    ended_at: endedAt ? new Date(endedAt) : null,
    ...extra,
  });
  await knex('conversations').insert([
    conversation(
      id(101),
      CALL_A1,
      HOTEL_A,
      '2026-11-20T03:30:00Z',
      '2026-11-20T03:32:30Z',
      {
        intent: 'NEW_RESERVATION, ENQUIRY,',
        summary: 'Guest booked two rooms.',
        recording_url: 's3://recordings/a1.wav',
      },
    ),
    // CALL_A2 also has an earlier ended conversation: the call counts once, from the latest.
    conversation(
      id(112),
      CALL_A2,
      HOTEL_A,
      '2026-11-20T14:50:00Z',
      '2026-11-20T14:55:00Z',
    ),
    conversation(
      id(102),
      CALL_A2,
      HOTEL_A,
      '2026-11-20T15:00:00Z',
      '2026-11-20T15:01:00Z',
    ),
    conversation(
      id(103),
      CALL_B1,
      HOTEL_B,
      '2026-11-20T16:00:00Z',
      '2026-11-20T16:01:00Z',
      { summary: 'Asked about parking.' },
    ),
    conversation(
      id(104),
      CALL_FOREIGN,
      HOTEL_FOREIGN,
      '2026-11-20T17:00:00Z',
      '2026-11-20T17:01:00Z',
    ),
    conversation(
      id(105),
      CALL_A_NOT_ENDED,
      HOTEL_A,
      '2026-11-20T18:00:00Z',
      null,
    ),
    conversation(id(106), SMS_A, HOTEL_A, '2026-11-10T12:00:00Z', null),
    conversation(id(107), CHAT_A, HOTEL_A, '2026-11-21T12:00:00Z', null),
    conversation(id(108), EMAIL_B, HOTEL_B, '2026-11-20T12:00:00Z', null),
    conversation(
      id(109),
      SMS_FOREIGN,
      HOTEL_FOREIGN,
      '2026-11-20T12:00:00Z',
      null,
    ),
    conversation(
      id(110),
      SMS_SUMMARY_COPY_ONLY,
      HOTEL_A,
      '2026-11-20T03:33:00Z',
      null,
    ),
    conversation(
      id(111),
      SMS_B_WITH_COPY,
      HOTEL_B,
      '2026-11-20T16:02:00Z',
      null,
    ),
    conversation(
      id(113),
      CALL_A_VAPI_PRIVATE,
      HOTEL_A,
      '2026-10-05T10:00:00Z',
      '2026-10-05T10:02:00Z',
      {
        recording_url:
          'https://0a1b2c.r2.cloudflarestorage.com/recordings/private.wav',
      },
    ),
    conversation(
      id(114),
      CALL_A_PUBLIC_LINK,
      HOTEL_A,
      '2026-10-05T11:00:00Z',
      '2026-10-05T11:02:00Z',
      { recording_url: 'https://storage.example/recordings/public.wav' },
    ),
    conversation(
      id(115),
      SMS_A_WITH_BLANKS,
      HOTEL_A,
      '2026-10-06T12:00:00Z',
      null,
    ),
    conversation(
      id(116),
      SMS_A_ONLY_BLANKS,
      HOTEL_A,
      '2026-10-06T13:00:00Z',
      null,
    ),
  ]);

  const message = (
    conversationId: string,
    role: string,
    text: string | null,
    at: string,
  ) => ({
    conversation_id: conversationId,
    role,
    message: text,
    timestamp: new Date(at),
    created_at: new Date(at),
  });
  await knex('conversation_messages').insert([
    message(
      id(101),
      'SYSTEM',
      'You are the hotel assistant.',
      '2026-11-20T03:30:00Z',
    ),
    message(id(101), 'AI', 'Hi, how can I help?', '2026-11-20T03:30:01Z'),
    message(id(101), 'USER', 'Do you have a room?', '2026-11-20T03:30:05Z'),
    message(id(101), 'TOOL_CALLS', null, '2026-11-20T03:30:06Z'),
    message(id(101), 'AI', '  ', '2026-11-20T03:30:07Z'),
    message(id(106), 'USER', 'Is breakfast included?', '2026-11-20T15:59:00Z'),
    message(id(106), 'AI', 'Yes, from 7 to 10.', '2026-11-20T15:59:30Z'),
    message(
      id(106),
      'AI',
      'Response from the manager at Hotel A: We will call you.',
      '2026-11-20T16:00:00Z',
    ),
    message(
      id(106),
      'AI',
      'response from MANAGER: Parking is free: lot B.',
      '2026-11-20T16:00:30Z',
    ),
    // Same text as CALL_A1's summary, but from another visitor: a real reply.
    message(id(107), 'USER', 'Hi from the website', '2026-11-21T12:00:00Z'),
    message(id(107), 'AI', 'Guest booked two rooms.', '2026-11-21T12:01:00Z'),
    message(id(108), 'USER', 'Is there a gym?', '2026-11-20T12:00:00Z'),
    message(id(109), 'USER', 'Foreign guest text', '2026-11-20T12:00:00Z'),
    message(id(110), 'AI', 'Guest booked two rooms.', '2026-11-20T03:33:00Z'),
    message(id(111), 'AI', 'Asked about parking.', '2026-11-20T16:02:00Z'),
    message(id(111), 'USER', 'One more question', '2026-11-20T16:05:00Z'),
    message(id(111), 'AI', 'Sure, go ahead.', '2026-11-20T16:06:00Z'),
    message(id(115), 'USER', 'Any rooms tonight?', '2026-10-06T12:00:00Z'),
    message(id(115), 'USER', '   ', '2026-10-06T12:01:00Z'),
    message(id(115), 'USER', '\u00a0\n', '2026-10-06T12:02:00Z'),
    message(id(115), 'AI', 'Response from Manager:   ', '2026-10-06T12:03:00Z'),
    message(
      id(115),
      'AI',
      '  Response from the manager at Hotel A: \n ',
      '2026-10-06T12:04:00Z',
    ),
    message(id(115), 'AI', 'Yes, two.', '2026-10-06T12:05:00Z'),
    message(id(115), 'AI', ' \t', '2026-10-06T12:06:00Z'),
    message(id(116), 'USER', '  ', '2026-10-06T13:00:00Z'),
    message(id(116), 'AI', 'Response from Manager:', '2026-10-06T13:01:00Z'),
  ]);

  await knex('escalations').insert([
    {
      id: id(201),
      hotel_id: HOTEL_A,
      session_id: CALL_A1,
      phone_number: '15550001',
      full_name: 'Ann Guest',
      message: 'Please call about parking.',
      status: 'OPEN',
      created_at: new Date('2026-11-20T03:32:00Z'),
    },
    {
      id: id(202),
      hotel_id: HOTEL_A,
      session_id: SMS_A,
      phone_number: '15550006',
      full_name: null,
      message: 'Wants a late check-out.',
      status: 'OPEN',
      created_at: new Date('2026-11-20T16:01:00Z'),
    },
  ]);

  const reservation = (
    reservationId: string,
    sessionId: string,
    bookingId: string,
    status: string,
    createdAt: string,
    hotelId: string = HOTEL_A,
  ) => ({
    id: reservationId,
    business_id: 1000,
    hotel_id: hotelId,
    booking_id: bookingId,
    status,
    payment_status: status === 'ACTIVE' ? 'PAID' : 'PENDING',
    check_in: '2026-12-01',
    check_out: '2026-12-03',
    num_adults: 2,
    num_children: 0,
    customer_id: id(900),
    phone_number: '15550001',
    source: 'DAISY',
    type: 'CALL',
    session_id: sessionId,
    created_at: new Date(createdAt),
    updated_at: new Date(createdAt),
  });
  await knex('reservations').insert([
    reservation(id(301), CALL_A1, 'BK100_1', 'ACTIVE', '2026-11-20T03:31:00Z'),
    reservation(id(302), CALL_A1, 'BK100_2', 'ACTIVE', '2026-11-20T03:31:00Z'),
    reservation(id(303), SMS_A, 'BK200', 'INACTIVE', '2026-11-20T16:00:00Z'),
    // Booked on a Hotel A call but for Hotel B (in the key) and another client's hotel.
    reservation(
      id(304),
      CALL_A2,
      'BK300',
      'ACTIVE',
      '2026-11-20T15:00:30Z',
      HOTEL_B,
    ),
    reservation(
      id(305),
      CALL_A2,
      'BK400',
      'ACTIVE',
      '2026-11-20T15:00:40Z',
      HOTEL_FOREIGN,
    ),
  ]);
}

describe('guest logs routes (/api/guest-logs, core JWT)', () => {
  let knex: Knex;
  // Undefined until beforeAll gets that far, so afterAll releases only what was set up.
  let teardownDb: (() => Promise<void>) | undefined;
  let unbindDb: (() => void) | undefined;
  let server: Server | undefined;
  let port: number;
  let baseUrl: string;

  async function request(
    path: string,
    token: string | null = TOKEN_A,
    init: RequestInit = {},
  ) {
    const response = await fetch(`${baseUrl}/api/guest-logs${path}`, {
      ...init,
      headers: {
        ...(token !== null ? { Authorization: `Bearer ${token}` } : {}),
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    const text = await response.text();
    let body: any = text;
    try {
      body = JSON.parse(text);
    } catch {
      // Empty bodies stay as text.
    }
    return { status: response.status, headers: response.headers, body };
  }

  const get = (path: string, token: string | null = TOKEN_A) =>
    request(path, token);

  /** A GET with the request target sent exactly as written, which fetch would normalise first. */
  function rawGet(
    target: string,
    token: string = TOKEN_A,
  ): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      const socket = connect(port, '127.0.0.1', () => {
        socket.write(
          `GET ${target} HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${token}\r\nConnection: close\r\n\r\n`,
        );
      });
      let answer = '';
      socket.setEncoding('utf8');
      socket.on('data', (chunk: string) => (answer += chunk));
      socket.on('error', reject);
      socket.on('close', () => {
        const [head, ...rest] = answer.split('\r\n\r\n');
        resolve({
          status: Number(head.split(' ')[1]),
          body: rest.join('\r\n\r\n'),
        });
      });
    });
  }

  const ids = (response: { body: { data: { id: string }[] } }) =>
    response.body.data.map((item) => item.id);

  beforeAll(async () => {
    jwksTesting.clearJwksCache();
    jest.spyOn(jwksTesting.jwksHttp, 'fetchJwksHttp').mockImplementation(
      async () =>
        ({
          ok: true,
          status: 200,
          json: async () => JWKS,
        }) as Response,
    );
    ({ knex, teardown: teardownDb } = await createPgMemTestContext({
      seedHotel: false,
    }));
    await seed(knex);
    // Production singletons capture the database when their module loads, so the app loads after binding.
    unbindDb = bindTestDatabaseKnex(knex);
    const { default: app } = await import('@/app');
    const started = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    server = started;
    port = (started.address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}`;
  }, 30_000);

  afterAll(async () => {
    const started = server;
    try {
      if (started) {
        await new Promise((resolve) => started.close(resolve));
      }
    } finally {
      try {
        unbindDb?.();
        await teardownDb?.();
      } finally {
        jest.restoreAllMocks();
        jwksTesting.clearJwksCache();
      }
    }
  });

  beforeEach(() => {
    mockedLogKpi.mockClear();
    Object.values(mockedLogger).forEach((fn) => (fn as jest.Mock).mockClear());
  });

  describe('auth: the hotel comes from the core JWT only', () => {
    const routes = [
      '/calls',
      `/calls/${CALL_A1}`,
      '/conversations',
      `/conversations/${SMS_A}`,
      '/daily-volumes',
    ];

    it.each(routes)('answers 401 without a token (%s)', async (path) => {
      const response = await get(path, null);
      expect(response.status).toBe(401);
      expect(JSON.stringify(response.body)).not.toContain('Guest');
    });

    it.each([
      ['a malformed token', 'not-a-jwt'],
      [
        'a token signed with another key',
        coreToken({
          businessEnts: [businessEnt('hotel-a', { daisyId: HOTEL_A })],
          privateKey: otherKeys.privateKey,
        }),
      ],
      [
        'an expired token',
        coreToken({
          businessEnts: [businessEnt('hotel-a', { daisyId: HOTEL_A })],
          expiresInSeconds: -60,
        }),
      ],
      [
        'a valid token whose business entity has no Daisy hotel',
        coreToken({
          businessEnts: [businessEnt('hotel-a', { alfredId: 'prop_a' })],
        }),
      ],
      [
        'an HS256 token signed with a guessed secret',
        jwt.sign(
          { id: 'x', username: 'x', role: 'ADMIN', hotel_id: HOTEL_A },
          'guessed-secret',
        ),
      ],
    ])('answers 401 for %s', async (_label, token) => {
      const response = await get('/calls', token);
      expect(response.status).toBe(401);
      expect(response.body.data).toBeUndefined();
    });

    it('answers 401 for a dxk_ API key sent straight to Daisy', async () => {
      const response = await request('/calls', null, {
        headers: { 'X-API-Key': 'dxk_abcdefghijklmnopqrstuvwxyz0123456789AB' },
      });
      expect(response.status).toBe(401);
    });

    it("reads only the token's hotel, whatever hotel_id the query names", async () => {
      const range = 'from=2026-11-19&to=2026-11-21';
      for (const extra of [
        '',
        `&hotel_id=${HOTEL_B}`,
        `&hotel_id=${HOTEL_FOREIGN}`,
        `&hotel=${HOTEL_B}`,
      ]) {
        const calls = await get(`/calls?${range}${extra}`);
        expect(calls.status).toBe(200);
        expect(ids(calls)).toEqual([CALL_A2, CALL_A1]);

        const volumes = await get(`/daily-volumes?${range}${extra}`);
        expect(
          volumes.body.data.map((row: { hotel_id: string }) => row.hotel_id),
        ).toEqual([HOTEL_A, HOTEL_A, HOTEL_A]);
      }

      const callsB = await get(`/calls?${range}`, TOKEN_B);
      expect(ids(callsB)).toEqual([CALL_B1]);
    });

    it("answers 404 for another hotel's call or conversation", async () => {
      expect((await get(`/calls/${CALL_B1}`)).status).toBe(404);
      expect((await get(`/calls/${CALL_A1}`, TOKEN_B)).status).toBe(404);
      expect((await get(`/conversations/${EMAIL_B}`)).status).toBe(404);
      expect((await get(`/conversations/${SMS_A}`, TOKEN_B)).status).toBe(404);
    });

    it('takes the Daisy id from crossData.daisy_ref_id when serviceRefs has none', async () => {
      const token = coreToken({
        businessEnts: [
          {
            ...businessEnt('hotel-b', {}),
            crossData: { daisy_ref_id: HOTEL_B },
          },
        ],
      });
      const response = await get('/calls?from=2026-11-19&to=2026-11-21', token);
      expect(response.status).toBe(200);
      expect(ids(response)).toEqual([CALL_B1]);
    });

    it('answers 403 for a system-admin token without a hotel', async () => {
      const response = await get(
        '/calls',
        coreToken({ permissions: ['admin'] }),
      );
      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe('forbidden');
    });

    it.each([
      ['a hotel Daisy does not have', 'e0000000-0000-4000-8000-000000000005'],
      ['a deleted hotel', HOTEL_DELETED],
      ['a Daisy id that is not a uuid', 'hotel-a'],
    ])('answers 404 for a token naming %s', async (_label, daisyId) => {
      const response = await get(
        '/calls',
        coreToken({ businessEnts: [businessEnt('x', { daisyId })] }),
      );
      expect(response.status).toBe(404);
      expect(response.body.error).toEqual({
        code: 'not_found',
        message: 'Hotel not found',
      });
    });
  });

  describe('methods and unknown paths', () => {
    it.each(['POST', 'PUT', 'PATCH', 'DELETE'])(
      'refuses %s with 405 and Allow: GET',
      async (method) => {
        for (const path of ['/calls', `/calls/${CALL_A1}`, '/daily-volumes']) {
          const response = await request(path, TOKEN_A, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ hotel_id: HOTEL_B }),
          });
          expect(response.status).toBe(405);
          expect(response.headers.get('allow')).toBe('GET');
          expect(response.body.error.code).toBe('method_not_allowed');
        }
        const rows = await knex('sessions').count('id as count').first();
        expect(Number(rows?.count)).toBe(SESSION_COUNT);
      },
    );

    it('refuses HEAD too, which Express would otherwise answer from the GET routes', async () => {
      for (const path of ['/calls', `/calls/${CALL_A1}`, '/daily-volumes']) {
        const response = await request(path, TOKEN_A, { method: 'HEAD' });
        expect(response.status).toBe(405);
        expect(response.headers.get('allow')).toBe('GET');
        expect(response.headers.get('cache-control')).toBe('no-store');
      }
      expect(mockedLogKpi).not.toHaveBeenCalledWith(
        expect.objectContaining({ stat: KpiStat.GuestLogsRequest }),
      );
    });

    it('checks the token before the method', async () => {
      const response = await request('/calls', null, { method: 'DELETE' });
      expect(response.status).toBe(401);
    });

    it.each([
      '/nope',
      '',
      '/calls/x/transcript',
      '/hotels',
      '/alfred/sends',
      '/stats/daily',
    ])('answers 404 not_found for %j', async (path) => {
      const response = await get(path);
      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe('not_found');
      expect(response.headers.get('cache-control')).toBe('no-store');
    });
  });

  describe('logging', () => {
    function everythingLogged(): string {
      return inspect(
        [
          mockedLogKpi.mock.calls,
          ...Object.values(mockedLogger).map(
            (fn) => (fn as jest.Mock).mock.calls,
          ),
        ],
        { depth: null, maxStringLength: null, maxArrayLength: null },
      );
    }

    /** The request logger's line for the answer, written when the response has been sent. */
    async function outgoingResponseLog(): Promise<
      { body?: unknown } | undefined
    > {
      const find = () =>
        (mockedLogger.info as jest.Mock).mock.calls.find(
          ([message]) => message === 'Outgoing Response',
        )?.[1];
      for (let waited = 0; !find() && waited < 50; waited += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      return find();
    }

    it('never logs the token or the guest data it returns', async () => {
      const forged = coreToken({
        businessEnts: [businessEnt('hotel-a', { daisyId: HOTEL_A })],
        privateKey: otherKeys.privateKey,
      });
      const consoleSpies = (
        ['log', 'info', 'warn', 'error', 'debug'] as const
      ).map((method) =>
        jest.spyOn(console, method).mockImplementation(() => {}),
      );
      try {
        expect((await get(`/calls/${CALL_A1}`)).status).toBe(200);
        expect((await get(`/conversations/${SMS_A}`)).status).toBe(200);
        expect((await get('/calls', forged)).status).toBe(401);
        expect(
          (await request('/calls', TOKEN_A, { method: 'POST' })).status,
        ).toBe(405);

        const logged =
          everythingLogged() +
          inspect(
            consoleSpies.map((spy) => spy.mock.calls),
            { depth: null },
          );
        // The request and the KPI were logged at all, so the check below means something.
        expect(logged).toContain('/api/guest-logs/calls');
        expect(logged).toContain(KpiStat.GuestLogsRequest);
        for (const token of [TOKEN_A, forged]) {
          expect(logged).not.toContain(token);
          expect(logged).not.toContain(token.split('.')[2]);
        }
        for (const guestData of [
          'Do you have a room?',
          'Guest booked two rooms.',
          'Is breakfast included?',
          'Ann Guest',
        ]) {
          expect(logged).not.toContain(guestData);
        }
      } finally {
        consoleSpies.forEach((spy) => spy.mockRestore());
      }
    });

    it.each([
      [
        'an absolute-form target',
        `http://daisy.internal/api/guest-logs/calls/${CALL_A1}`,
      ],
      ['an extra slash after /api', `/api//guest-logs/calls/${CALL_A1}`],
      ['an extra slash after /guest-logs', `/api/guest-logs//calls/${CALL_A1}`],
      ['a backslash and a fragment', `/api/guest-logs\\/calls/${CALL_A1}#top`],
      ['a query and a fragment', `/api/guest-logs/calls/${CALL_A1}?x=1#top`],
    ])(
      'never logs the guest data of a request sent with %s',
      async (_label, target) => {
        const response = await rawGet(target);
        // The handler answered with guest data, so there was something to leak.
        expect(response.status).toBe(200);
        expect(response.body).toContain('Do you have a room?');

        expect((await outgoingResponseLog())?.body).toBe('[REDACTED]');

        const logged = everythingLogged();
        for (const guestData of [
          'Do you have a room?',
          'Guest booked two rooms.',
          'Ann Guest',
          '15550001',
        ]) {
          expect(logged).not.toContain(guestData);
        }
        expect(logged).not.toContain(TOKEN_A);
      },
    );

    it('keeps its answers out of the request log wherever the router is mounted', async () => {
      const [{ default: express }, { requestLogger }, { default: router }] =
        await Promise.all([
          import('express'),
          import('@/middleware/requestLogger'),
          import('@/router/api/guestLogsRouter'),
        ]);
      const elsewhere = express().use(requestLogger).use('/elsewhere', router);
      const mounted = await new Promise<Server>((resolve) => {
        const started = elsewhere.listen(0, '127.0.0.1', () =>
          resolve(started),
        );
      });
      try {
        const { port } = mounted.address() as AddressInfo;
        const response = await fetch(`http://127.0.0.1:${port}/elsewhere/nope`);
        expect(response.status).toBe(404);
        expect((await response.json()).error.code).toBe('not_found');
        expect((await outgoingResponseLog())?.body).toBe('[REDACTED]');
      } finally {
        await new Promise((resolve) => mounted.close(resolve));
      }
    });

    it("counts every request once, for the token's hotel: ok, refused (4xx) or failed (500)", async () => {
      await get('/calls?from=2026-11-19&to=2026-11-21');
      await get('/calls?limit=101');
      await get(`/conversations/${EMAIL_B}`);
      await get('/daily-volumes', coreToken({ permissions: ['admin'] }));
      await get(
        '/calls',
        coreToken({ businessEnts: [businessEnt('x', { daisyId: 'hotel-a' })] }),
      );
      mockGeneratePresignedUrl.mockRejectedValueOnce(
        new Error('no AWS credentials'),
      );
      expect((await get(`/calls/${CALL_A1}`)).status).toBe(200);
      const findCall = jest
        .spyOn(GuestLogsRepository.prototype, 'findCall')
        .mockRejectedValueOnce(new Error('database is down'));
      expect((await get(`/calls/${CALL_A1}`)).status).toBe(500);
      findCall.mockRestore();

      const kpis = mockedLogKpi.mock.calls
        .map(([event]) => event)
        .filter((event) => event.stat.startsWith('guest_logs.'));
      const kpi = (stat: string, route: string, clientId?: string) => ({
        stat,
        value: 1,
        contextName: `guestLogs.${route}`,
        clientId,
      });
      expect(kpis).toEqual([
        kpi(KpiStat.GuestLogsRequest, 'calls', HOTEL_A),
        kpi(KpiStat.GuestLogsRequestRefused, 'calls', HOTEL_A),
        kpi(KpiStat.GuestLogsRequestRefused, 'conversationDetail', HOTEL_A),
        kpi(KpiStat.GuestLogsRequestRefused, 'dailyVolumes', undefined),
        kpi(KpiStat.GuestLogsRequestRefused, 'calls', 'hotel-a'),
        kpi(KpiStat.GuestLogsRecordingLinkFailed, 'callDetail', HOTEL_A),
        kpi(KpiStat.GuestLogsRequest, 'callDetail', HOTEL_A),
        kpi(KpiStat.GuestLogsRequestFailed, 'callDetail', HOTEL_A),
      ]);
    });
  });

  describe('GET /calls', () => {
    const range = 'from=2026-11-19&to=2026-11-21';

    it("lists the hotel's ended calls, newest first", async () => {
      const response = await get(`/calls?${range}`);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(ids(response)).toEqual([CALL_A2, CALL_A1]);
      expect(response.body.pagination).toEqual({
        page: 1,
        limit: 50,
        total: 2,
        has_more: false,
      });
    });

    it('maps a call with its reservations, staff messages and transfer flag', async () => {
      const response = await get(`/calls?${range}`);
      const call = response.body.data.find(
        (c: { id: string }) => c.id === CALL_A1,
      );
      expect(call).toEqual({
        id: CALL_A1,
        hotel_id: HOTEL_A,
        started_at: '2026-11-20T03:30:00.000Z',
        ended_at: '2026-11-20T03:32:30.000Z',
        duration_seconds: 150,
        caller_phone_number: '15550001',
        hotel_phone_number: '1888a000',
        summary: 'Guest booked two rooms.',
        intents: ['NEW_RESERVATION', 'ENQUIRY'],
        transferred_to_staff: true,
        staff_messages: 1,
        reservations: [
          {
            booking_id: 'BK100_1',
            status: 'ACTIVE',
            payment_status: 'PAID',
            check_in: '2026-12-01',
            check_out: '2026-12-03',
            created_at: '2026-11-20T03:31:00.000Z',
          },
          expect.objectContaining({ booking_id: 'BK100_2' }),
        ],
        has_recording: true,
      });
    });

    it("leaves out reservations booked on the hotel's call for another hotel", async () => {
      const response = await get(`/calls?${range}`);
      const call = response.body.data.find(
        (c: { id: string }) => c.id === CALL_A2,
      );
      expect(call.reservations).toEqual([]);

      const detail = await get(`/calls/${CALL_A2}`);
      expect(detail.body.data.reservations).toEqual([]);
    });

    it('returns a call with two ended conversations once, from the latest one', async () => {
      const response = await get(`/calls?${range}`);
      expect(response.body.pagination.total).toBe(2);
      expect(response.body.data[0]).toEqual(
        expect.objectContaining({
          id: CALL_A2,
          started_at: '2026-11-20T15:00:00.000Z',
          ended_at: '2026-11-20T15:01:00.000Z',
          duration_seconds: 60,
        }),
      );

      const detail = await get(`/calls/${CALL_A2}`);
      expect(detail.body.data).toEqual(
        expect.objectContaining({
          started_at: '2026-11-20T15:00:00.000Z',
          duration_seconds: 60,
        }),
      );
    });

    it('paginates with totals across pages', async () => {
      const first = await get(`/calls?${range}&limit=1`);
      expect(ids(first)).toEqual([CALL_A2]);
      expect(first.body.pagination).toEqual({
        page: 1,
        limit: 1,
        total: 2,
        has_more: true,
      });
      const second = await get(`/calls?${range}&limit=1&page=2`);
      expect(ids(second)).toEqual([CALL_A1]);
      expect(second.body.pagination.has_more).toBe(false);
    });

    it.each([
      ['a range over 31 days', 'from=2026-10-01&to=2026-11-20'],
      ['from after to', 'from=2026-11-20&to=2026-11-10'],
      ['a malformed date', 'from=20-11-2026'],
      ['limit over 100', 'limit=101'],
      ['page 0', 'page=0'],
      ['a repeated parameter', 'from=2026-11-01&from=2026-11-02'],
      ['year 0, which Postgres cannot read', 'from=0000-01-01&to=0000-01-02'],
      ['dates past year 9998', 'from=9999-12-30&to=9999-12-31'],
    ])('returns 400 invalid_request for %s', async (_label, query) => {
      const response = await get(`/calls?${query}`);
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('invalid_request');
    });
  });

  describe('GET /calls/:id', () => {
    it('returns the transcript, a presigned recording and staff message details', async () => {
      const response = await get(`/calls/${CALL_A1}`);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const call = response.body.data;
      expect(call.transcript).toEqual([
        {
          role: 'agent',
          text: 'Hi, how can I help?',
          at: '2026-11-20T03:30:01.000Z',
        },
        {
          role: 'guest',
          text: 'Do you have a room?',
          at: '2026-11-20T03:30:05.000Z',
        },
      ]);
      expect(call.recording_url).toBe(
        `https://presigned.test/${encodeURIComponent('s3://recordings/a1.wav')}`,
      );
      expect(Date.parse(call.recording_url_expires_at)).toBeGreaterThan(
        Date.now(),
      );
      expect(call.staff_message_details).toEqual([
        {
          id: id(201),
          created_at: '2026-11-20T03:32:00.000Z',
          guest_name: 'Ann Guest',
          phone_number: '15550001',
          message: 'Please call about parking.',
          status: 'OPEN',
        },
      ]);
      expect(mockedLogKpi).toHaveBeenCalledWith(
        expect.objectContaining({ contextName: 'guestLogs.callDetail' }),
      );
    });

    it("has no recording while it is only in Vapi's private storage", async () => {
      const detail = await get(`/calls/${CALL_A_VAPI_PRIVATE}`);
      expect(detail.status).toBe(200);
      expect(detail.body.data).toEqual(
        expect.objectContaining({
          has_recording: false,
          recording_url: null,
          recording_url_expires_at: null,
        }),
      );
      expect(JSON.stringify(detail.body)).not.toContain('cloudflarestorage');

      const list = await get('/calls?from=2026-10-05&to=2026-10-05');
      expect(
        list.body.data.map((call: { id: string; has_recording: boolean }) => [
          call.id,
          call.has_recording,
        ]),
      ).toEqual([
        [CALL_A_PUBLIC_LINK, true],
        [CALL_A_VAPI_PRIVATE, false],
      ]);
    });

    it('gives a public stored link as it is, with no expiry', async () => {
      const detail = await get(`/calls/${CALL_A_PUBLIC_LINK}`);
      expect(detail.body.data).toEqual(
        expect.objectContaining({
          has_recording: true,
          recording_url: 'https://storage.example/recordings/public.wav',
          recording_url_expires_at: null,
        }),
      );
    });

    it('still returns the call when the recording link cannot be signed: has_recording stays true and the link is null', async () => {
      mockGeneratePresignedUrl.mockRejectedValueOnce(
        new Error('no AWS credentials'),
      );
      const response = await get(`/calls/${CALL_A1}`);
      expect(response.status).toBe(200);
      expect(response.body.data.id).toBe(CALL_A1);
      expect(response.body.data.has_recording).toBe(true);
      expect(response.body.data.recording_url).toBeNull();
      expect(response.body.data.recording_url_expires_at).toBeNull();
      expect(Array.isArray(response.body.data.transcript)).toBe(true);
      expect(
        mockedLogKpi.mock.calls
          .map(([event]) => event.stat)
          .filter((stat) => stat === KpiStat.GuestLogsRecordingLinkFailed),
      ).toHaveLength(1);
    });

    it.each([
      ['another client', CALL_FOREIGN],
      ['a call that has not ended', CALL_A_NOT_ENDED],
      ['a text conversation id', SMS_A],
      ['a malformed id', 'not-a-uuid'],
      ['an injection attempt', `${CALL_A1}'%20OR%20'1'='1`],
    ])('returns 404 for %s', async (_label, callId) => {
      const response = await get(`/calls/${callId}`);
      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe('not_found');
    });
  });

  describe('GET /conversations', () => {
    const range = 'from=2026-11-19&to=2026-11-21';

    it('maps session types to channels, with message counts and handoffs', async () => {
      const response = await get(`/conversations?${range}`);
      expect(response.status).toBe(200);
      expect(ids(response).sort()).toEqual([SMS_A, CHAT_A].sort());
      const sms = response.body.data.find(
        (c: { id: string }) => c.id === SMS_A,
      );
      expect(sms).toEqual({
        id: SMS_A,
        hotel_id: HOTEL_A,
        channel: 'sms',
        guest_identifier: '15550006',
        started_at: '2026-11-10T12:00:00.000Z',
        last_message_at: '2026-11-20T16:00:30.000Z',
        guest_messages: 1,
        agent_messages: 1,
        staff_messages: 2,
        staff_handoffs: 1,
      });
      expect(
        response.body.data.find((c: { id: string }) => c.id === CHAT_A),
      ).toEqual(
        expect.objectContaining({
          channel: 'chat',
          guest_messages: 1,
          agent_messages: 1,
        }),
      );
      expect(response.body.pagination.total).toBe(2);
    });

    it("lists the other hotel's conversations for its own token", async () => {
      const response = await get(`/conversations?${range}`, TOKEN_B);
      const byId = Object.fromEntries(
        response.body.data.map((c: { id: string }) => [c.id, c]),
      );
      expect(Object.keys(byId).sort()).toEqual(
        [EMAIL_B, SMS_B_WITH_COPY].sort(),
      );
      expect(byId[EMAIL_B]).toEqual(
        expect.objectContaining({
          channel: 'email',
          guest_identifier: 'thread-123',
        }),
      );
      expect(byId[SMS_B_WITH_COPY]).toEqual(
        expect.objectContaining({
          guest_messages: 1,
          agent_messages: 1,
          staff_messages: 0,
          last_message_at: '2026-11-20T16:06:00.000Z',
        }),
      );
    });

    it('leaves out a session that holds only a copied call summary', async () => {
      const response = await get(`/conversations?${range}&channel=sms`);
      expect(ids(response)).toEqual([SMS_A]);
      expect(response.body.pagination.total).toBe(1);

      const detail = await get(`/conversations/${SMS_SUMMARY_COPY_ONLY}`);
      expect(detail.status).toBe(404);
    });

    it('counts the messages the conversation shows: blank ones and manager replies with no text are left out', async () => {
      const list = await get('/conversations?from=2026-10-06&to=2026-10-06');
      expect(list.status).toBe(200);
      expect(list.body.pagination.total).toBe(1);
      expect(list.body.data).toEqual([
        expect.objectContaining({
          id: SMS_A_WITH_BLANKS,
          guest_messages: 1,
          agent_messages: 1,
          staff_messages: 0,
          last_message_at: '2026-10-06T12:05:00.000Z',
        }),
      ]);

      const detail = await get(`/conversations/${SMS_A_WITH_BLANKS}`);
      expect(detail.body.data.messages).toEqual([
        {
          role: 'guest',
          text: 'Any rooms tonight?',
          at: '2026-10-06T12:00:00.000Z',
        },
        { role: 'agent', text: 'Yes, two.', at: '2026-10-06T12:05:00.000Z' },
      ]);

      // Nothing to show at all: not a conversation, like one holding only a copied call summary.
      expect((await get(`/conversations/${SMS_A_ONLY_BLANKS}`)).status).toBe(
        404,
      );

      const volumes = await get('/daily-volumes?from=2026-10-06&to=2026-10-06');
      expect(volumes.body.data).toEqual([
        expect.objectContaining({
          date: '2026-10-06',
          sms_conversations: 1,
          guest_text_messages: 1,
          agent_text_messages: 1,
        }),
      ]);
    });

    it('filters by channel and rejects unknown channels', async () => {
      const chat = await get(`/conversations?${range}&channel=chat`);
      expect(ids(chat)).toEqual([CHAT_A]);

      const bad = await get(`/conversations?${range}&channel=fax`);
      expect(bad.status).toBe(400);
      expect(bad.body.error.code).toBe('invalid_request');
    });
  });

  describe('GET /conversations/:id', () => {
    it('returns the messages of one conversation, staff replies without the prefix', async () => {
      const response = await get(`/conversations/${SMS_A}`);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.body.data).toEqual(
        expect.objectContaining({
          id: SMS_A,
          channel: 'sms',
          staff_handoffs: 1,
        }),
      );
      expect(response.body.data.messages).toEqual([
        {
          role: 'guest',
          text: 'Is breakfast included?',
          at: '2026-11-20T15:59:00.000Z',
        },
        {
          role: 'agent',
          text: 'Yes, from 7 to 10.',
          at: '2026-11-20T15:59:30.000Z',
        },
        {
          role: 'staff',
          text: 'We will call you.',
          at: '2026-11-20T16:00:00.000Z',
        },
        {
          role: 'staff',
          text: 'Parking is free: lot B.',
          at: '2026-11-20T16:00:30.000Z',
        },
      ]);
      expect(mockedLogKpi).toHaveBeenCalledWith(
        expect.objectContaining({
          contextName: 'guestLogs.conversationDetail',
          clientId: HOTEL_A,
        }),
      );
    });

    it('leaves the copied call summary out of the messages', async () => {
      const response = await get(`/conversations/${SMS_B_WITH_COPY}`, TOKEN_B);
      expect(response.status).toBe(200);
      expect(response.body.data.messages).toEqual([
        {
          role: 'guest',
          text: 'One more question',
          at: '2026-11-20T16:05:00.000Z',
        },
        {
          role: 'agent',
          text: 'Sure, go ahead.',
          at: '2026-11-20T16:06:00.000Z',
        },
      ]);
    });

    it.each([
      ['another client', SMS_FOREIGN],
      ['a call id', CALL_A1],
      ['a malformed id', 'not-a-uuid'],
    ])('returns 404 for %s', async (_label, conversationId) => {
      const response = await get(`/conversations/${conversationId}`);
      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe('not_found');
    });
  });

  describe('GET /daily-volumes', () => {
    it("buckets by the hotel's local day and includes zero days", async () => {
      const response = await get(
        '/daily-volumes?from=2026-11-19&to=2026-11-21',
      );
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const rows = response.body.data as Array<Record<string, unknown>>;
      expect(rows.map((r) => r.date)).toEqual([
        '2026-11-19',
        '2026-11-20',
        '2026-11-21',
      ]);

      // 03:30 UTC on Nov 20 is still Nov 19 in Chicago. No Alfred numbers: they come from Alfred.
      expect(rows[0]).toEqual({
        hotel_id: HOTEL_A,
        date: '2026-11-19',
        calls: 1,
        call_minutes: 2.5,
        calls_transferred: 1,
        staff_messages: 1,
        booking_links_sent: 1,
        bookings_paid: 1,
        sms_conversations: 0,
        chat_conversations: 0,
        email_conversations: 0,
        guest_text_messages: 0,
        agent_text_messages: 0,
      });
      // BK300 and BK400 were booked on CALL_A2 for other hotels, so only BK200 counts here.
      expect(rows[1]).toEqual(
        expect.objectContaining({
          calls: 1,
          call_minutes: 1,
          calls_transferred: 0,
          staff_messages: 1,
          booking_links_sent: 1,
          bookings_paid: 0,
          guest_text_messages: 1,
          agent_text_messages: 1,
        }),
      );
      expect(rows[2]).toEqual(
        expect.objectContaining({
          calls: 0,
          chat_conversations: 1,
          guest_text_messages: 1,
          agent_text_messages: 1,
        }),
      );
    });

    it('counts a booking for its own hotel, and leaves the copied call summary out (New York default)', async () => {
      const response = await get(
        '/daily-volumes?from=2026-11-19&to=2026-11-20',
        TOKEN_B,
      );
      const rows = response.body.data as Array<Record<string, unknown>>;
      expect(rows.map((r) => `${r.hotel_id}|${r.date}`)).toEqual([
        `${HOTEL_B}|2026-11-19`,
        `${HOTEL_B}|2026-11-20`,
      ]);
      expect(rows[0]).toEqual(
        expect.objectContaining({ calls: 0, call_minutes: 0 }),
      );
      // BK300 was booked on a Hotel A call for Hotel B, so it counts here.
      expect(rows[1]).toEqual(
        expect.objectContaining({
          calls: 1,
          email_conversations: 1,
          sms_conversations: 1,
          guest_text_messages: 2,
          agent_text_messages: 1,
          booking_links_sent: 1,
          bookings_paid: 1,
        }),
      );
    });

    it('returns 32 local days for a 31-day date-time range', async () => {
      const response = await get(
        '/daily-volumes?from=2026-10-01T00:00:00Z&to=2026-11-01T00:00:00Z',
      );
      expect(response.status).toBe(200);
      expect(response.body.data).toHaveLength(32);
    });

    it.each([
      ['a range over 31 days', 'from=2026-10-01&to=2026-11-20'],
      ['year 0', 'from=0000-01-01&to=0000-01-02'],
      ['dates past year 9998', 'from=9999-12-30&to=9999-12-31'],
      [
        'dates before 1970',
        'from=1969-12-30T00:00:00Z&to=1969-12-31T00:00:00Z',
      ],
    ])('refuses %s', async (_label, query) => {
      const response = await get(`/daily-volumes?${query}`);
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('invalid_request');
    });
  });
});
