/* global afterAll, beforeAll, beforeEach, describe, expect, it, jest */
import express from 'express';
import type { Server } from 'http';
import jwt from 'jsonwebtoken';
import type { AddressInfo } from 'net';
import { validateCoreJwt } from '../../auth/auth-core/validate-core-jwt';
import config from '../../config';
import { authMiddleware } from '../../middleware/authMiddleware';
import { UserRole } from '../../models/User';
import { UserRepository } from '../../repositories/UserRepository';
import { comparePassword } from '../../utils/hash';
import userRouter, { coreAdminUserRouter } from '../userRoute';

jest.mock('../../auth/auth-core/validate-core-jwt', () => ({
  validateCoreJwt: jest.fn(),
}));

const mockValidateCoreJwt = validateCoreJwt as jest.MockedFunction<
  typeof validateCoreJwt
>;

const jwtSecret = 'user-password-route-test-jwt-secret';
const CORE_ADMIN_TOKEN = 'core-admin-token';
const CORE_STAFF_TOKEN = 'core-staff-token';
const TARGET = {
  id: '22222222-2222-2222-2222-222222222222',
  username: 'frontdesk@hotel.com',
  role: UserRole.ADMIN,
  hotel_id: '11111111-1111-1111-1111-111111111111',
};
const LEGACY_SUPERADMIN = {
  id: '33333333-3333-3333-3333-333333333333',
  username: 'root@dextr.ai',
  role: UserRole.SUPERADMIN,
};
const legacySuperadminToken = () =>
  jwt.sign(LEGACY_SUPERADMIN, jwtSecret, { algorithm: 'HS256' });

const findByUsername = jest.spyOn(UserRepository.prototype, 'findByUsername');
const update = jest.spyOn(UserRepository.prototype, 'update');
// Prototype spies also cover the userService singleton that authMiddleware reads users through.
const findById = jest.spyOn(UserRepository.prototype, 'findById');

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  // Same mounts and order as src/router/index.ts.
  const app = express();
  app.use(express.json());
  app.use('/user', coreAdminUserRouter);
  app.use('/user', authMiddleware, userRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  jest.clearAllMocks();
  Object.assign(config, { JWT_SECRET: jwtSecret });
  mockValidateCoreJwt.mockImplementation(async (token) => {
    if (token === CORE_ADMIN_TOKEN) {
      return {
        ok: true,
        email: 'admin@dextr.ai',
        claims: { email: 'admin@dextr.ai', permissions: ['admin'] },
      };
    }
    if (token === CORE_STAFF_TOKEN) {
      return {
        ok: true,
        email: 'staff@hotel.com',
        claims: {
          email: 'staff@hotel.com',
          permissions: ['conversations:send'],
          businessEnts: [{ serviceRefs: { daisyId: TARGET.hotel_id } }],
        },
      };
    }
    return { ok: false, error: 'signature verification failed' };
  });
  findByUsername.mockImplementation(async (username) =>
    username === TARGET.username ? (TARGET as never) : (undefined as never),
  );
  update.mockImplementation(async (id) =>
    id === TARGET.id ? (TARGET as never) : null,
  );
  findById.mockImplementation(async (id) =>
    id === LEGACY_SUPERADMIN.id ? (LEGACY_SUPERADMIN as never) : null,
  );
});

function patch(path: string, body: unknown, token?: string) {
  return fetch(`${baseUrl}${path}`, {
    method: 'PATCH',
    headers: {
      'content-type': 'application/json',
      ...(token != null ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

const VALID_BODY = { username: TARGET.username, newPassword: 'n3w-Passw0rd!' };

describe('PATCH /user/password', () => {
  it('returns 401 without a token', async () => {
    const res = await patch('/user/password', VALID_BODY);

    expect(res.status).toBe(401);
    expect(update).not.toHaveBeenCalled();
  });

  it('returns 401 for an x-api-key without a bearer token', async () => {
    const res = await fetch(`${baseUrl}/user/password`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'x-api-key': 'k' },
      body: JSON.stringify(VALID_BODY),
    });

    expect(res.status).toBe(401);
    expect(update).not.toHaveBeenCalled();
  });

  it('rejects a legacy Daisy SUPERADMIN JWT that authMiddleware would accept', async () => {
    const token = legacySuperadminToken();
    // Sanity: the same token is a working SUPERADMIN token on the legacy routes.
    const legacy = await fetch(`${baseUrl}/user/${LEGACY_SUPERADMIN.id}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(legacy.status).toBe(200);

    const res = await patch('/user/password', VALID_BODY, token);

    expect(res.status).toBe(401);
    expect(update).not.toHaveBeenCalled();
  });

  it('returns 403 for a valid Core JWT without the admin permission', async () => {
    const res = await patch('/user/password', VALID_BODY, CORE_STAFF_TOKEN);

    expect(res.status).toBe(403);
    expect(update).not.toHaveBeenCalled();
  });

  it('hashes and saves the new password for a Core admin', async () => {
    const res = await patch('/user/password', VALID_BODY, CORE_ADMIN_TOKEN);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, username: TARGET.username });
    expect(update).toHaveBeenCalledTimes(1);
    const [id, data] = update.mock.calls[0];
    expect(id).toBe(TARGET.id);
    expect(Object.keys(data)).toEqual(['password']);
    expect(data.password).not.toBe(VALID_BODY.newPassword);
    // The same compare POST /auth/login uses.
    await expect(
      comparePassword(VALID_BODY.newPassword, data.password as string),
    ).resolves.toBe(true);
  });

  it('accepts a short password (Core rolls back to old passwords)', async () => {
    const res = await patch(
      '/user/password',
      { username: TARGET.username, newPassword: 'abc' },
      CORE_ADMIN_TOKEN,
    );

    expect(res.status).toBe(200);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('returns 404 for an unknown username', async () => {
    const res = await patch(
      '/user/password',
      { username: 'nobody@hotel.com', newPassword: 'whatever-123' },
      CORE_ADMIN_TOKEN,
    );

    expect(res.status).toBe(404);
    expect(update).not.toHaveBeenCalled();
  });

  it.each([
    ['missing username', { newPassword: 'x' }],
    ['blank username', { username: '  ', newPassword: 'x' }],
    ['missing newPassword', { username: TARGET.username }],
    ['empty newPassword', { username: TARGET.username, newPassword: '' }],
    ['non-string newPassword', { username: TARGET.username, newPassword: 5 }],
    [
      'newPassword over 256 chars',
      { username: TARGET.username, newPassword: 'a'.repeat(257) },
    ],
  ])('returns 400 for %s', async (_label, body) => {
    const res = await patch('/user/password', body, CORE_ADMIN_TOKEN);

    expect(res.status).toBe(400);
    expect(update).not.toHaveBeenCalled();
  });

  it('is not shadowed by PATCH /user/:id', async () => {
    const res = await patch('/user/password', VALID_BODY, CORE_ADMIN_TOKEN);

    expect(res.status).toBe(200);
    expect(findById).not.toHaveBeenCalled();
    expect(update.mock.calls.map(([id]) => id)).not.toContain('password');
  });
});

describe('PATCH /user/:id', () => {
  it('refuses a password in the body instead of storing it unhashed', async () => {
    const res = await patch(
      `/user/${TARGET.id}`,
      { password: 'plain-text', creatorRole: UserRole.SUPERADMIN },
      legacySuperadminToken(),
    );

    expect(res.status).toBe(400);
    expect(update).not.toHaveBeenCalled();
  });
});
