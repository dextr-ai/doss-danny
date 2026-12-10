/* global describe, expect, it, jest */
import { UserRole } from '../../models/User';
import { GuestMemoryService } from '../../services/guestMemory/guestMemoryService';
import { GuestMemoryController } from '../guestMemoryController';

const HOTEL = '11111111-1111-1111-1111-111111111111';

function res() {
  const r: {
    statusCode?: number;
    body?: unknown;
    status: jest.Mock;
    json: jest.Mock;
  } = {
    status: jest.fn(),
    json: jest.fn(),
  };
  r.status.mockImplementation((code: number) => {
    r.statusCode = code;
    return r;
  });
  r.json.mockImplementation((body: unknown) => {
    r.body = body;
    return r;
  });
  return r;
}

function req(
  user: Record<string, unknown> | undefined,
  phone = '+15555550142',
) {
  return {
    params: { id: HOTEL },
    body: {},
    user,
    get: (h: string) =>
      h.toLowerCase() === 'x-phone-number' ? phone : undefined,
  } as never;
}

describe('GuestMemoryController', () => {
  const service = {
    getMemory: jest
      .fn()
      .mockResolvedValue({ memory: {}, text: 'Returning guest.' }),
    forgetGuest: jest.fn().mockResolvedValue(true),
    backfillHotel: jest.fn().mockResolvedValue(1),
  } as unknown as GuestMemoryService;
  const controller = new GuestMemoryController(service);

  it('shows the memory to an admin of that hotel', async () => {
    const r = res();
    await controller.getGuestMemory(
      req({ role: UserRole.ADMIN, hotel_id: HOTEL }),
      r as never,
    );
    expect(r.statusCode).toBe(200);
  });

  it('refuses an admin of another hotel', async () => {
    const r = res();
    await controller.getGuestMemory(
      req({ role: UserRole.ADMIN, hotel_id: 'other' }),
      r as never,
    );
    expect(r.statusCode).toBe(403);
    const d = res();
    await controller.forgetGuestMemory(
      req({ role: UserRole.ADMIN, hotel_id: 'other' }),
      d as never,
    );
    expect(d.statusCode).toBe(403);
  });

  it('refuses users who are not admins, and asks for the phone header', async () => {
    const r = res();
    await controller.getGuestMemory(
      req({ role: 'user', hotel_id: HOTEL }),
      r as never,
    );
    expect(r.statusCode).toBe(403);
    const n = res();
    await controller.getGuestMemory(
      req({ role: UserRole.SUPERADMIN }, ''),
      n as never,
    );
    expect(n.statusCode).toBe(400);
  });

  it('lets only a superadmin start a backfill', async () => {
    const a = res();
    await controller.backfillGuestMemory(
      req({ role: UserRole.ADMIN, hotel_id: HOTEL }),
      a as never,
    );
    expect(a.statusCode).toBe(403);
    const s = res();
    await controller.backfillGuestMemory(
      req({ role: UserRole.SUPERADMIN }),
      s as never,
    );
    expect(s.statusCode).toBe(202);
  });
});
