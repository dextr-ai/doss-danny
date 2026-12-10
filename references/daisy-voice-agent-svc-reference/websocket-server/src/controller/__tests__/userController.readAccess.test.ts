/* global describe, expect, it, jest */
import type { Response } from 'express';
import { UserRole } from '../../models/User';
import { UserService } from '../../services/user/userService';
import { AuthenticatedRequest } from '../../types/customRequest';
import { UserController } from '../userController';

type TestResponse = Response & { statusCode?: number; body?: unknown };

function createResponse(): TestResponse {
  const res = { statusCode: 200 } as TestResponse;
  res.status = ((code: number) => {
    res.statusCode = code;
    return res;
  }) as Response['status'];
  res.json = ((payload: unknown) => {
    res.body = payload;
    return res;
  }) as Response['json'];
  return res;
}

const USER = {
  id: 'u-1',
  username: 'owner@hotel-a.com',
  role: 'admin',
  hotel_id: 'h-a',
};

function setup() {
  const service = {
    getUsers: jest.fn().mockResolvedValue([USER]),
    getUserById: jest.fn().mockResolvedValue(USER),
  };
  return {
    service,
    controller: new UserController(service as unknown as UserService),
  };
}

function request(role: UserRole, params: Record<string, string> = {}) {
  return { user: { role }, params } as unknown as AuthenticatedRequest;
}

describe('UserController read access', () => {
  it.each([UserRole.ADMIN, UserRole.USER, UserRole.NO_ACCESS])(
    'refuses to list users for %s',
    async (role) => {
      const { service, controller } = setup();
      const res = createResponse();

      await controller.getUsers(request(role), res);

      expect(res.statusCode).toBe(403);
      expect(service.getUsers).not.toHaveBeenCalled();
    },
  );

  it.each([UserRole.ADMIN, UserRole.USER, UserRole.NO_ACCESS])(
    'refuses to look up a user by id for %s',
    async (role) => {
      const { service, controller } = setup();
      const res = createResponse();

      await controller.getUserById(request(role, { id: 'u-1' }), res);

      expect(res.statusCode).toBe(403);
      expect(service.getUserById).not.toHaveBeenCalled();
    },
  );

  it('refuses a request with no user attached', async () => {
    const { service, controller } = setup();
    const res = createResponse();

    await controller.getUsers(
      { params: {} } as unknown as AuthenticatedRequest,
      res,
    );

    expect(res.statusCode).toBe(403);
    expect(service.getUsers).not.toHaveBeenCalled();
  });

  it('lets a superadmin list users and look one up', async () => {
    const { controller } = setup();
    const list = createResponse();
    const one = createResponse();

    await controller.getUsers(request(UserRole.SUPERADMIN), list);
    await controller.getUserById(
      request(UserRole.SUPERADMIN, { id: 'u-1' }),
      one,
    );

    expect(list.statusCode).toBe(200);
    expect(list.body).toEqual([USER]);
    expect(one.statusCode).toBe(200);
    expect(one.body).toEqual(USER);
  });
});
