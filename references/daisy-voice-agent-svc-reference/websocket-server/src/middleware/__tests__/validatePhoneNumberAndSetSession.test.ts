import type { Response } from 'express';
import { CustomRequest } from '../../customheaderTypes/express';
import { SessionType } from '../../dtos/enum/SessionType';
import { validatePhoneNumber } from '../validatePhoneNumberAndSetSession';

jest.mock('../../utils/logger', () => ({
  __esModule: true,
  default: {
    error: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.mock('../../services/hotel/hotelService', () => ({
  hotelService: {},
}));

jest.mock('../../services/session/SessionService', () => ({
  __esModule: true,
  default: {},
}));

function createRequest(
  sessionType: SessionType,
  callerPhoneNumber: string,
): CustomRequest {
  return {
    body: {
      session_type: sessionType,
      caller_phone_number: callerPhoneNumber,
    },
    get: jest.fn(),
  } as unknown as CustomRequest;
}

describe('validatePhoneNumber opaque caller ids', () => {
  const res = {} as Response;

  it('trims an EMAIL conversation id before it becomes the request phone number', async () => {
    const req = createRequest(SessionType.EMAIL, '  thread-1 ');
    const next = jest.fn();

    await validatePhoneNumber(req, res, next);

    expect(req.phoneNumber).toBe('thread-1');
    expect(next).toHaveBeenCalledWith();
  });

  it('leaves a CHAT conversation id untouched', async () => {
    const req = createRequest(SessionType.CHAT, '  thread-1 ');
    const next = jest.fn();

    await validatePhoneNumber(req, res, next);

    expect(req.phoneNumber).toBe('  thread-1 ');
    expect(next).toHaveBeenCalledWith();
  });
});
