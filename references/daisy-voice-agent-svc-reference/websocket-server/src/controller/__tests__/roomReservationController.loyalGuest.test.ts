/* global afterEach, beforeEach, describe, expect, it, jest */
import { CloudbedsDoorCodeService } from '@/cloudbeds/services/doorCodeService';
import { CloudbedsGuestUpdateService } from '@/cloudbeds/services/guestUpdateService';
import { RoomReservationController } from '@/controller/roomReservationController';
import { CustomRequest } from '@/customheaderTypes/express';
import { LockboxCodeService } from '@/lockbox/services/lockboxCodeService';
import { RemoteLockDoorCodeService } from '@/remotelock/services/doorCodeService';
import { CodeSmsService } from '@/services/doorLock/codeSmsService';
import { DoorCodeDeliveryService } from '@/services/doorLock/doorCodeDeliveryService';
import { GuestVerificationService } from '@/services/doorLock/guestVerificationService';
import { EmergencyPhoneAlertService } from '@/services/escalation/emergencyPhoneAlertService';
import { LoyalGuestService } from '@/services/guestLoyalty/loyalGuestService';
import { HotelService } from '@/services/hotel/hotelService';
import { HotelConfigurationService } from '@/services/hotelConfiguration/hotelConfigurationService';
import { RoomReservationService } from '@/services/roomReservation/roomReservationService';
import logger from '@/utils/logger';
import { Response } from 'express';

const HOTEL_ID = 'hotel-1850';
const CALLER = '19108918338';
const HOTEL = { id: HOTEL_ID, name: 'The 1850 Hotel' };
const CONFIGURATION = {
  call_forwarding_configuration: { loyal_guest: { enabled: true } },
};
const LOYAL = {
  found: true,
  is_loyal: true,
  first_name: 'Sarah',
  stay_count: 4,
  threshold: 3,
};

describe('RoomReservationController loyal guest', () => {
  let controller: RoomReservationController;
  let getHotelById: jest.Mock;
  let getHotelConfigurationByHotelId: jest.Mock;
  let lookup: jest.Mock;
  let jsonSpy: jest.Mock;
  let statusSpy: jest.Mock;
  let mockRes: Response;
  let error: jest.SpyInstance;

  beforeEach(() => {
    jsonSpy = jest.fn();
    statusSpy = jest.fn().mockReturnValue({ json: jsonSpy, send: jest.fn() });
    mockRes = { status: statusSpy } as unknown as Response;
    getHotelById = jest.fn().mockResolvedValue(HOTEL);
    getHotelConfigurationByHotelId = jest.fn().mockResolvedValue(CONFIGURATION);
    lookup = jest.fn().mockResolvedValue(LOYAL);
    error = jest.spyOn(logger, 'error').mockImplementation(() => logger);

    controller = new RoomReservationController(
      {} as unknown as RoomReservationService,
      {} as unknown as RemoteLockDoorCodeService,
      { getHotelById } as unknown as HotelService,
      {
        getHotelConfigurationByHotelId,
      } as unknown as HotelConfigurationService,
      {} as unknown as Pick<CloudbedsDoorCodeService, 'getDoorCodes'>,
      {} as unknown as LockboxCodeService,
      {} as unknown as CodeSmsService,
      {} as unknown as GuestVerificationService,
      {} as unknown as EmergencyPhoneAlertService,
      {} as unknown as DoorCodeDeliveryService,
      {} as unknown as CloudbedsGuestUpdateService,
      { lookup } as unknown as LoyalGuestService,
    );
  });

  afterEach(() => {
    error.mockRestore();
  });

  function request(
    sessionType: string,
    phoneNumber = CALLER,
    body: Record<string, unknown> = {},
  ): CustomRequest {
    return {
      body: {
        session_type: sessionType,
        caller_phone_number: '+15555550100',
        ...body,
      },
      hotelId: HOTEL_ID,
      phoneNumber,
      sessionType,
    } as unknown as CustomRequest;
  }

  it.each([['CALL'], ['SMS']])(
    "looks up the %s caller's own number and answers 200",
    async (sessionType) => {
      await controller.getLoyalGuest(request(sessionType), mockRes);

      expect(getHotelById).toHaveBeenCalledWith(HOTEL_ID);
      expect(lookup).toHaveBeenCalledWith(HOTEL, CONFIGURATION, {
        callerNumber: CALLER,
        includeLastStay: false,
      });
      expect(statusSpy).toHaveBeenCalledWith(200);
      expect(jsonSpy).toHaveBeenCalledWith(LOYAL);
    },
  );

  it.each([[true], ['true']])(
    'asks for the last stay with include_last_stay %p',
    async (includeLastStay) => {
      await controller.getLoyalGuest(
        request('CALL', CALLER, { include_last_stay: includeLastStay }),
        mockRes,
      );

      expect(lookup).toHaveBeenCalledWith(HOTEL, CONFIGURATION, {
        callerNumber: CALLER,
        includeLastStay: true,
      });
    },
  );

  it.each([['SMS'], ['CHAT']])(
    'never asks for the last stay on a %s session, whose sender is easier to fake than a caller ID',
    async (sessionType) => {
      await controller.getLoyalGuest(
        request(sessionType, CALLER, { include_last_stay: true }),
        mockRes,
      );

      expect(lookup).toHaveBeenCalledWith(
        HOTEL,
        CONFIGURATION,
        expect.objectContaining({ includeLastStay: false }),
      );
      expect(statusSpy).toHaveBeenCalledWith(200);
    },
  );

  it.each([['TYPO'], ['call'], ['']])(
    'answers 400 for the session_type %p, which is not a known session type',
    async (sessionType) => {
      await controller.getLoyalGuest(request(sessionType), mockRes);

      expect(lookup).not.toHaveBeenCalled();
      expect(statusSpy).toHaveBeenCalledWith(400);
    },
  );

  it('answers 400 for an include_last_stay that is not true or false', async () => {
    await controller.getLoyalGuest(
      request('CALL', CALLER, { include_last_stay: 'the king room' }),
      mockRes,
    );

    expect(lookup).not.toHaveBeenCalled();
    expect(statusSpy).toHaveBeenCalledWith(400);
  });

  it.each([['CHAT'], ['EMAIL'], ['WEB']])(
    'looks up no number for a %s session, whose id is not a phone the guest holds',
    async (sessionType) => {
      await controller.getLoyalGuest(
        request(sessionType, 'web-chat-session-1'),
        mockRes,
      );

      expect(lookup).toHaveBeenCalledWith(HOTEL, CONFIGURATION, {
        callerNumber: undefined,
        includeLastStay: false,
      });
      expect(statusSpy).toHaveBeenCalledWith(200);
    },
  );

  it.each([
    ["a hidden caller ID's stand-in", 'CALL', '266696687'],
    ['a short number', 'SMS', '5550100'],
  ])('looks up no number for %s', async (_label, sessionType, phoneNumber) => {
    await controller.getLoyalGuest(request(sessionType, phoneNumber), mockRes);

    expect(lookup).toHaveBeenCalledWith(HOTEL, CONFIGURATION, {
      callerNumber: undefined,
      includeLastStay: false,
    });
  });

  it('never looks up a number sent in the body', async () => {
    await controller.getLoyalGuest(
      request('CALL', CALLER, { phone: '+15555550199' }),
      mockRes,
    );

    const calls = JSON.stringify(lookup.mock.calls);
    expect(calls).not.toContain('15555550100');
    expect(calls).not.toContain('15555550199');
  });

  it('answers disabled as a 200', async () => {
    lookup.mockResolvedValue({ found: false, is_loyal: false, disabled: true });

    await controller.getLoyalGuest(request('CALL'), mockRes);

    expect(statusSpy).toHaveBeenCalledWith(200);
    expect(jsonSpy).toHaveBeenCalledWith({
      found: false,
      is_loyal: false,
      disabled: true,
    });
  });

  it('answers 400 when the hotel is unknown', async () => {
    await controller.getLoyalGuest(
      { ...request('CALL'), hotelId: undefined } as unknown as CustomRequest,
      mockRes,
    );

    expect(lookup).not.toHaveBeenCalled();
    expect(statusSpy).toHaveBeenCalledWith(400);
  });
});
