/* global beforeEach, describe, expect, it, jest */
import { RoomReservationController } from '@/controller/roomReservationController';
import { CustomRequest } from '@/customheaderTypes/express';
import { LockboxCodeService } from '@/lockbox/services/lockboxCodeService';
import { LockboxCodeFailureReason } from '@/lockbox/types';
import { RemoteLockDoorCodeService } from '@/remotelock/services/doorCodeService';
import { CodeSmsService } from '@/services/doorLock/codeSmsService';
import { RoomReservationService } from '@/services/roomReservation/roomReservationService';
import { Response } from 'express';

const HOTEL_ID = 'hotel-1';

/** What an older tool sends: the last name on the booking, the check-out date and the caller's first name. */
const BODY = {
  last_name: 'Lovelace',
  check_out_date: '2026-10-30',
  caller_first_name: 'Ada',
  session_type: 'CALL',
};

const FOUND = {
  success: true,
  lockbox_number: '4',
  code: '*4821',
  lockboxes: [{ lockbox_number: '4', room_number: '8', code: '*4821' }],
};
const FOUND_READ_OUT = {
  ...FOUND,
  code_read_out: 'star... four... eight... two... one...',
  lockboxes: [
    {
      ...FOUND.lockboxes[0],
      code_read_out: 'star... four... eight... two... one...',
    },
  ],
};

describe('RoomReservationController.getLockboxCodeByName', () => {
  let controller: RoomReservationController;
  let getLockboxCode: jest.Mock;
  let textCodesToCaller: jest.Mock;
  let jsonSpy: jest.Mock;
  let statusSpy: jest.Mock;
  let mockRes: Response;

  beforeEach(() => {
    jsonSpy = jest.fn();
    statusSpy = jest.fn().mockReturnValue({ json: jsonSpy });
    mockRes = { status: statusSpy } as unknown as Response;
    getLockboxCode = jest.fn().mockResolvedValue(FOUND);
    // A hotel that doesn't text codes, as most don't.
    textCodesToCaller = jest.fn().mockResolvedValue(undefined);

    controller = new RoomReservationController(
      {} as RoomReservationService,
      {} as RemoteLockDoorCodeService,
      undefined,
      undefined,
      undefined,
      { getLockboxCode } as unknown as LockboxCodeService,
      { textCodesToCaller } as unknown as CodeSmsService,
    );
  });

  function request(
    body: Record<string, unknown>,
    overrides: Partial<CustomRequest> = {},
  ): CustomRequest {
    return {
      body,
      phoneNumber: '15557778888',
      assistantPhoneNumber: '15550001111',
      hotelId: HOTEL_ID,
      sessionType: 'CALL',
      ...overrides,
    } as unknown as CustomRequest;
  }

  it("looks the code up by the name the booking is under, for the session's hotel, and returns the result with each code written out to read aloud", async () => {
    await controller.getLockboxCodeByName(
      request({
        name: ' Jaden Shibilsky ',
        session_type: 'CALL',
        assistant_phone_number: '15550001111',
      }) as never,
      mockRes,
    );

    expect(getLockboxCode).toHaveBeenCalledWith(HOTEL_ID, {
      names: ['Jaden Shibilsky'],
      checkOutDate: undefined,
      roomNumber: undefined,
    });
    expect(textCodesToCaller).toHaveBeenCalledWith(HOTEL_ID, '15557778888', [
      { room: '8', lockbox: '4', code: '*4821' },
    ]);
    expect(statusSpy).toHaveBeenCalledWith(200);
    expect(jsonSpy).toHaveBeenCalledWith(FOUND_READ_OUT);
  });

  it('passes the check-out date and a room, trimmed, and a room sent as a number', async () => {
    await controller.getLockboxCodeByName(
      request({
        name: 'Ada',
        check_out_date: ' 2026-10-30 ',
        room_number: 14,
        session_type: 'CALL',
      }) as never,
      mockRes,
    );

    expect(getLockboxCode).toHaveBeenCalledWith(HOTEL_ID, {
      names: ['Ada'],
      checkOutDate: '2026-10-30',
      roomNumber: '14',
    });
  });

  it("still takes an older tool's last name, check-out date and caller's own name", async () => {
    await controller.getLockboxCodeByName(
      request({
        ...BODY,
        caller_first_name: ' Grace ',
        caller_last_name: ' Hopper ',
      }) as never,
      mockRes,
    );

    expect(getLockboxCode).toHaveBeenCalledWith(HOTEL_ID, {
      names: ['Lovelace', 'Grace Hopper'],
      callerName: 'Grace Hopper',
      checkOutDate: '2026-10-30',
      roomNumber: undefined,
    });
  });

  it("reads an older tool's caller name with the booking's last name", async () => {
    await controller.getLockboxCodeByName(request(BODY) as never, mockRes);

    expect(getLockboxCode.mock.calls[0][1].names).toEqual([
      'Lovelace',
      'Ada Lovelace',
    ]);
  });

  it.each([[''], ['  '], [null]])(
    'drops a check_out_date, caller_last_name and room_number of %j',
    async (blank) => {
      await controller.getLockboxCodeByName(
        request({
          ...BODY,
          check_out_date: blank,
          caller_last_name: blank,
          room_number: blank,
        }) as never,
        mockRes,
      );

      expect(getLockboxCode).toHaveBeenCalledWith(HOTEL_ID, {
        names: ['Lovelace', 'Ada Lovelace'],
        callerName: 'Ada Lovelace',
        checkOutDate: undefined,
        roomNumber: undefined,
      });
    },
  );

  it('never reads a booking id or a guest name from a lookup', async () => {
    await controller.getLockboxCodeByName(
      request({
        name: 'Ada',
        booking_id: '6098484913491',
        customer_name: 'Ada Lovelace',
        booking_phone: '5552223333',
        session_type: 'CALL',
      }) as never,
      mockRes,
    );

    expect(getLockboxCode).toHaveBeenCalledWith(HOTEL_ID, {
      names: ['Ada'],
      checkOutDate: undefined,
      roomNumber: undefined,
    });
  });

  it('passes more_than_one_match on as a 200, and never texts', async () => {
    getLockboxCode.mockResolvedValue({
      success: false,
      reason: LockboxCodeFailureReason.MORE_THAN_ONE_MATCH,
    });

    await controller.getLockboxCodeByName(
      request({ name: 'Ada', session_type: 'CALL' }) as never,
      mockRes,
    );

    expect(textCodesToCaller).not.toHaveBeenCalled();
    expect(statusSpy).toHaveBeenCalledWith(200);
    expect(jsonSpy).toHaveBeenCalledWith({
      success: false,
      reason: 'more_than_one_match',
    });
  });

  it.each([[true], [false]])(
    'adds sms_sent: %s when the hotel texts codes',
    async (sent) => {
      textCodesToCaller.mockResolvedValue(sent);

      await controller.getLockboxCodeByName(request(BODY) as never, mockRes);

      expect(statusSpy).toHaveBeenCalledWith(200);
      expect(jsonSpy).toHaveBeenCalledWith({
        ...FOUND_READ_OUT,
        sms_sent: sent,
      });
    },
  );

  it.each([['SMS'], ['CHAT'], ['WEB'], [undefined]])(
    'gives no number to text for a %s session',
    async (sessionType) => {
      await controller.getLockboxCodeByName(
        request(
          { ...BODY, session_type: sessionType ?? 'CALL' },
          { sessionType },
        ) as never,
        mockRes,
      );

      expect(textCodesToCaller).toHaveBeenCalledWith(
        HOTEL_ID,
        undefined,
        expect.any(Array),
      );
    },
  );

  it('answers a refusal with a 200 the agent can act on, and never texts', async () => {
    getLockboxCode.mockResolvedValue({
      success: false,
      reason: LockboxCodeFailureReason.RESERVATION_NOT_FOUND,
    });

    await controller.getLockboxCodeByName(request(BODY) as never, mockRes);

    expect(textCodesToCaller).not.toHaveBeenCalled();
    expect(statusSpy).toHaveBeenCalledWith(200);
    expect(jsonSpy).toHaveBeenCalledWith({
      success: false,
      reason: 'reservation_not_found',
    });
  });

  it.each([
    [
      'without any name',
      { session_type: 'CALL' },
      'Missing name: ask for the name the booking is under',
    ],
    [
      'with only blank or letterless names',
      {
        name: '  ',
        last_name: ',',
        caller_first_name: '42',
        session_type: 'CALL',
      },
      'Missing name: ask for the name the booking is under',
    ],
    [
      'with a name that is not text',
      { name: 7, session_type: 'CALL' },
      'name must be a string',
    ],
    [
      'with a name over 100 characters',
      { name: 'L'.repeat(101), session_type: 'CALL' },
      'name must be at most 100 characters',
    ],
    [
      'with a last_name that is not text',
      { ...BODY, last_name: 7 },
      'last_name must be a string',
    ],
    [
      'with a check_out_date that is not YYYY-MM-DD',
      { ...BODY, check_out_date: '10/30/2026' },
      'check_out_date must be in YYYY-MM-DD format',
    ],
    [
      'with a caller_first_name over 100 characters',
      { ...BODY, caller_first_name: 'A'.repeat(101) },
      'caller_first_name',
    ],
    [
      'with a caller_last_name that is not text',
      { ...BODY, caller_last_name: ['Hopper'] },
      'caller_last_name must be a string',
    ],
    [
      'with a room_number that is neither text nor a number',
      { ...BODY, room_number: true },
      'room_number must be a string or a number',
    ],
    [
      'without session_type',
      { ...BODY, session_type: undefined },
      'Missing session_type',
    ],
  ])('rejects a request %s', async (_case, body, message) => {
    await controller.getLockboxCodeByName(request(body) as never, mockRes);

    expect(statusSpy).toHaveBeenCalledWith(400);
    expect(jsonSpy.mock.calls[0][0].message).toContain(message);
    expect(getLockboxCode).not.toHaveBeenCalled();
  });

  it('rejects a request whose hotel was not resolved', async () => {
    await controller.getLockboxCodeByName(
      request(BODY, { hotelId: undefined }) as never,
      mockRes,
    );

    expect(statusSpy).toHaveBeenCalledWith(400);
    expect(getLockboxCode).not.toHaveBeenCalled();
  });

  it('answers 500 when the lookup throws unexpectedly', async () => {
    getLockboxCode.mockRejectedValue(new Error('database is down'));

    await controller.getLockboxCodeByName(request(BODY) as never, mockRes);

    expect(statusSpy).toHaveBeenCalledWith(500);
  });
});
