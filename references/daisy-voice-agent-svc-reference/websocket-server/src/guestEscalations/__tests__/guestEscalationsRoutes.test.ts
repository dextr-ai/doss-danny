/* global afterAll, beforeAll, beforeEach, describe, expect, it, jest, RequestInit, Response */
import { __for_testing as jwksTesting } from '@/auth/auth-core/internal/validate-jwt-with-cached-jwks';
import { notificationFactory } from '@/services/notification/notificationFactory';
import { bindTestDatabaseKnex } from '@/test/db/bindTestDatabase';
import { createPgMemTestContext } from '@/test/db/createPgMemTestContext';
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

const HOTEL_A = 'a0000000-0000-4000-8000-000000000001';
const HOTEL_B = 'b0000000-0000-4000-8000-000000000002';
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SESSION_CALL = id(1);
const SESSION_SMS = id(2);
const SESSION_EMAIL = id(3);
const SESSION_B = id(4);
const ESC_CALL = id(11);
const ESC_SMS = id(12);
const ESC_EMAIL = id(13);
const ESC_DONE = id(14);
const ESC_B = id(15);
const CHAT_ID = '-100123';

const KID = 'guest-escalations-test-kid';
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

function coreToken(args: { hotelId: string; permissions: string[] }): string {
  const now = Math.floor(Date.now() / 1000);
  const head = b64(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: KID }));
  const body = b64(
    JSON.stringify({
      tokenType: 'user-context',
      sub: 'automation-user',
      email: 'api-key-1@automation.dextr.ai',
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
  const now = new Date();
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600_000);
  await knex('hotels').insert([
    {
      id: HOTEL_A,
      name: 'The Windmoor',
      business_id: 1001,
      notification_type: 'SLACK',
      telegram_check_in_group_id: CHAT_ID,
      created_at: now,
      updated_at: now,
    },
    {
      id: HOTEL_B,
      name: 'Hotel B',
      business_id: 1002,
      notification_type: 'SLACK',
      created_at: now,
      updated_at: now,
    },
  ]);
  const session = (sessionId: string, hotelId: string, type: string) => ({
    id: sessionId,
    hotel_id: hotelId,
    session_type: type,
    session_status: 'ended',
    caller_phone_number: '15550001',
    assistant_phone_number: '18285550100',
    created_at: now,
    updated_at: now,
  });
  await knex('sessions').insert([
    session(SESSION_CALL, HOTEL_A, 'CALL'),
    session(SESSION_SMS, HOTEL_A, 'SMS'),
    session(SESSION_EMAIL, HOTEL_A, 'EMAIL'),
    session(SESSION_B, HOTEL_B, 'SMS'),
  ]);
  const escalation = (
    escalationId: string,
    hotelId: string,
    sessionId: string,
    status: string,
    ageHours: number,
  ) => ({
    id: escalationId,
    hotel_id: hotelId,
    session_id: sessionId,
    status,
    full_name: 'Jane Guest',
    phone_number: '+15550001',
    message: `Message ${escalationId.slice(-2)}`,
    external_message_id: `ts-${escalationId.slice(-2)}`,
    created_at: hoursAgo(ageHours),
    updated_at: hoursAgo(ageHours),
  });
  await knex('escalations').insert([
    escalation(ESC_CALL, HOTEL_A, SESSION_CALL, 'OPEN', 1),
    escalation(ESC_SMS, HOTEL_A, SESSION_SMS, 'IN_PROGRESS', 2),
    escalation(ESC_EMAIL, HOTEL_A, SESSION_EMAIL, 'OPEN', 3),
    escalation(ESC_DONE, HOTEL_A, SESSION_CALL, 'DONE', 4),
    escalation(ESC_B, HOTEL_B, SESSION_B, 'OPEN', 1),
  ]);
}

describe('escalation routes (/api/guest-escalations, core JWT)', () => {
  let knex: Knex;
  let teardownDb: (() => Promise<void>) | undefined;
  let unbindDb: (() => void) | undefined;
  let server: Server | undefined;
  let baseUrl: string;
  const editMessage = jest.fn();

  async function call(
    method: 'GET' | 'POST',
    path: string,
    options: { token?: string | null; body?: unknown } = {},
  ) {
    const token = options.token === undefined ? SENDER_TOKEN : options.token;
    const init: RequestInit = {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token !== null ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(options.body !== undefined
        ? { body: JSON.stringify(options.body) }
        : {}),
    };
    const response = await fetch(
      `${baseUrl}/api/guest-escalations${path}`,
      init,
    );
    return {
      status: response.status,
      headers: response.headers,
      body: (await response.json()) as any,
    };
  }
  const status = (escalationId: string) =>
    knex('escalations').where({ id: escalationId }).first('status');

  beforeAll(async () => {
    jwksTesting.clearJwksCache();
    jest
      .spyOn(jwksTesting.jwksHttp, 'fetchJwksHttp')
      .mockImplementation(
        async () =>
          ({ ok: true, status: 200, json: async () => JWKS }) as Response,
      );
    jest
      .spyOn(notificationFactory, 'getChatService')
      .mockReturnValue({ editMessage } as never);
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

  beforeEach(() => {
    editMessage.mockReset().mockResolvedValue(undefined);
    Object.values(logger).forEach((fn) => (fn as jest.Mock).mockClear());
  });

  describe('list and get', () => {
    it('lists the hotel open escalations with their source, newest first', async () => {
      const response = await call('GET', '', { token: READER_TOKEN });

      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(
        response.body.data.map((e: any) => [e.id, e.source, e.status]),
      ).toEqual([
        [ESC_CALL, 'call', 'pending'],
        [ESC_SMS, 'sms', 'in_progress'],
        [ESC_EMAIL, 'email', 'pending'],
      ]);
      expect(response.body.data[0]).toMatchObject({
        reason: `Message ${ESC_CALL.slice(-2)}`,
        guest_name: 'Jane Guest',
        guest_phone_number: '+15550001',
        conversation_id: SESSION_CALL,
        resolved_at: null,
      });
      expect(response.body.data[2].guest_phone_number).toBeNull();
      expect(response.body.pagination).toEqual({
        page: 1,
        limit: 50,
        total: 3,
        has_more: false,
      });
    });

    it('never lists another hotel escalation, and filters by status', async () => {
      const all = await call('GET', '?status=all');
      expect(all.body.data.map((e: any) => e.id)).not.toContain(ESC_B);
      expect(all.body.pagination.total).toBe(4);

      const resolved = await call('GET', '?status=resolved');
      expect(resolved.body.data.map((e: any) => e.id)).toEqual([ESC_DONE]);
      expect(resolved.body.data[0].resolved_at).toEqual(expect.any(String));

      const silent = await call('GET', '?status=resolved_silently');
      expect(silent.body.data).toEqual([]);
    });

    it('pages, and refuses a bad status', async () => {
      const page = await call('GET', '?limit=2&page=2');
      expect(page.body.data.map((e: any) => e.id)).toEqual([ESC_EMAIL]);
      expect(page.body.pagination).toMatchObject({ total: 3, has_more: false });
      expect((await call('GET', '?status=nope')).status).toBe(400);
    });

    it('gets one, and answers 404 for another hotel or an unknown id', async () => {
      const own = await call('GET', `/${ESC_SMS}`, { token: READER_TOKEN });
      expect(own.status).toBe(200);
      expect(own.body.data).toMatchObject({ id: ESC_SMS, source: 'sms' });
      expect((await call('GET', `/${ESC_B}`)).status).toBe(404);
      expect((await call('GET', `/${id(99)}`)).status).toBe(404);
      expect((await call('GET', '/not-an-id')).status).toBe(404);
    });

    it('refuses a request without a token', async () => {
      expect((await call('GET', '', { token: null })).status).toBe(401);
    });
  });

  describe('set status', () => {
    it('refuses a read-only key and changes nothing', async () => {
      const response = await call('POST', `/${ESC_CALL}/status`, {
        token: READER_TOKEN,
        body: { status: 'resolved', notify_guest: false },
      });
      expect(response.status).toBe(403);
      expect((await status(ESC_CALL)).status).toBe('OPEN');
      expect(editMessage).not.toHaveBeenCalled();
    });

    it("answers 404 for another hotel's escalation", async () => {
      const response = await call('POST', `/${ESC_B}/status`, {
        body: { status: 'resolved', notify_guest: false },
      });
      expect(response.status).toBe(404);
      expect((await status(ESC_B)).status).toBe('OPEN');
    });

    it('refuses a bad body', async () => {
      for (const body of [
        {},
        { status: 'open' },
        { status: 'resolved', notify_guest: 'no' },
        { status: 'resolved', notify_guest: true },
        { status: 'resolved' },
        { status: 'in_progress' },
        { status: 'resolved_silently', notify_guest: true },
      ]) {
        const response = await call('POST', `/${ESC_CALL}/status`, { body });
        expect(response.status).toBe(400);
      }
      expect((await status(ESC_CALL)).status).toBe('OPEN');
    });

    it('a dry run answers as the real call would and changes nothing', async () => {
      const response = await call('POST', `/${ESC_CALL}/status?dry_run=true`, {
        body: { status: 'resolved', notify_guest: false },
      });
      expect(response.status).toBe(200);
      expect(response.body.data).toMatchObject({
        dry_run: true,
        previous_status: 'pending',
        status: 'resolved',
        changed: true,
        chat_updated: false,
      });
      expect((await status(ESC_CALL)).status).toBe('OPEN');
      expect(editMessage).not.toHaveBeenCalled();
    });

    it('marks in progress and then done, editing the chat alert each time', async () => {
      const progress = await call('POST', `/${ESC_CALL}/status`, {
        body: { status: 'in_progress', notify_guest: false },
      });
      expect(progress.status).toBe(200);
      expect(progress.body.data).toMatchObject({
        previous_status: 'pending',
        status: 'in_progress',
        changed: true,
        chat_updated: true,
      });
      expect((await status(ESC_CALL)).status).toBe('IN_PROGRESS');
      expect(editMessage).toHaveBeenLastCalledWith(
        CHAT_ID,
        `ts-${ESC_CALL.slice(-2)}`,
        expect.objectContaining({
          message: expect.stringContaining('In progress'),
        }),
      );

      const done = await call('POST', `/${ESC_CALL}/status`, {
        body: { status: 'resolved', notify_guest: false },
      });
      expect(done.body.data).toMatchObject({
        previous_status: 'in_progress',
        status: 'resolved',
        changed: true,
        chat_updated: true,
      });
      expect((await status(ESC_CALL)).status).toBe('DONE');
      const edited = editMessage.mock.calls.at(-1)?.[2].message as string;
      expect(edited).toContain('Done');
      expect(edited).toContain('New Escalation Received:');
      expect(edited).toContain(`Message ${ESC_CALL.slice(-2)}`);
    });

    it('a repeat of the same status changes nothing and leaves the alert alone', async () => {
      const response = await call('POST', `/${ESC_CALL}/status`, {
        body: { status: 'resolved_silently' },
      });
      expect(response.status).toBe(200);
      expect(response.body.data).toMatchObject({
        status: 'resolved',
        changed: false,
        chat_updated: false,
      });
      expect(editMessage).not.toHaveBeenCalled();
    });

    it('refuses to reopen a resolved escalation', async () => {
      const response = await call('POST', `/${ESC_DONE}/status`, {
        body: { status: 'in_progress', notify_guest: false },
      });
      expect(response.status).toBe(409);
      expect((await status(ESC_DONE)).status).toBe('DONE');
    });

    it('saves the status and says so when the chat alert cannot be updated', async () => {
      editMessage.mockRejectedValue(new Error('slack down'));
      const response = await call('POST', `/${ESC_EMAIL}/status`, {
        body: { status: 'resolved', notify_guest: false },
      });
      expect(response.status).toBe(200);
      expect(response.body.data).toMatchObject({
        changed: true,
        chat_updated: false,
        chat_update_error: expect.any(String),
      });
      expect((await status(ESC_EMAIL)).status).toBe('DONE');
    });
  });
});
