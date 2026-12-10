/* global beforeEach, describe, expect, it, jest */
import { CloudbedsDoorCodeService } from '@/cloudbeds/services/doorCodeService';
import { RoomReservationController } from '@/controller/roomReservationController';
import { CustomRequest } from '@/customheaderTypes/express';
import { LockboxCodeService } from '@/lockbox/services/lockboxCodeService';
import { RemoteLockDoorCodeService } from '@/remotelock/services/doorCodeService';
import { CodeSmsService } from '@/services/doorLock/codeSmsService';
import { GuestVerificationService } from '@/services/doorLock/guestVerificationService';
import { EmergencyPhoneAlertService } from '@/services/escalation/emergencyPhoneAlertService';
import { HotelService } from '@/services/hotel/hotelService';
import { HotelConfigurationService } from '@/services/hotelConfiguration/hotelConfigurationService';
import { RoomReservationService } from '@/services/roomReservation/roomReservationService';
import { Response } from 'express';

jest.mock('@/utils/logger', () => ({
  __esModule: true,
  default: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

const HOTEL_ID = 'hotel-1';
const SESSION_ID = '44444444-4444-4444-8444-444444444444';
const CALLER = '+15555550123';
const HOTEL = { id: HOTEL_ID, name: 'The Getaway' };
const CONFIGURATION = {
  call_forwarding_configuration: { emergency_phone_alert: { enabled: true } },
};

describe('RoomReservationController emergency phone alert', () => {
  let controller: RoomReservationController;
  let getHotelById: jest.Mock;
  let getHotelConfigurationByHotelId: jest.Mock;
  let alertManager: jest.Mock;
  let jsonSpy: jest.Mock;
  let statusSpy: jest.Mock;
  let mockRes: Response;

  beforeEach(() => {
    jsonSpy = jest.fn();
    statusSpy = jest.fn().mockReturnValue({ json: jsonSpy, send: jest.fn() });
    mockRes = { status: statusSpy } as unknown as Response;
    getHotelById = jest.fn().mockResolvedValue(HOTEL);
    getHotelConfigurationByHotelId = jest.fn().mockResolvedValue(CONFIGURATION);
    alertManager = jest
      .fn()
      .mockResolvedValue({ success: true, alerted: true, call_id: 'call-1' });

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
      { alertManager } as unknown as EmergencyPhoneAlertService,
    );
  });

  function request(body: Record<string, unknown>): CustomRequest {
    return {
      body: { session_type: 'CALL', ...body },
      hotelId: HOTEL_ID,
      phoneNumber: CALLER,
      sessionId: SESSION_ID,
      sessionType: 'CALL',
    } as unknown as CustomRequest;
  }

  it("alerts the hotel's manager for this call with the summary", async () => {
    await controller.sendEmergencyPhoneAlert(
      request({ summary: '  Smoke and a fire alarm in townhome 3 ' }) as never,
      mockRes,
    );

    expect(alertManager).toHaveBeenCalledWith(HOTEL, CONFIGURATION, {
      sessionId: SESSION_ID,
      callerNumber: CALLER,
      summary: 'Smoke and a fire alarm in townhome 3',
    });
    expect(statusSpy).toHaveBeenCalledWith(200);
    expect(jsonSpy).toHaveBeenCalledWith({
      success: true,
      alerted: true,
      call_id: 'call-1',
    });
  });

  it.each([{}, { summary: '' }, { summary: null }])(
    'still alerts without a summary (%j)',
    async (body) => {
      await controller.sendEmergencyPhoneAlert(request(body) as never, mockRes);

      expect(alertManager).toHaveBeenCalledWith(HOTEL, CONFIGURATION, {
        sessionId: SESSION_ID,
        callerNumber: CALLER,
        summary: undefined,
      });
      expect(statusSpy).toHaveBeenCalledWith(200);
    },
  );

  it('answers a refusal as a 200 the agent can act on', async () => {
    alertManager.mockResolvedValue({
      success: false,
      alerted: false,
      reason: 'not_enabled',
    });

    await controller.sendEmergencyPhoneAlert(
      request({ summary: 'Gas smell in room 2' }) as never,
      mockRes,
    );

    expect(statusSpy).toHaveBeenCalledWith(200);
    expect(jsonSpy).toHaveBeenCalledWith({
      success: false,
      alerted: false,
      reason: 'not_enabled',
    });
  });

  it('rejects a summary that is not text', async () => {
    await controller.sendEmergencyPhoneAlert(
      request({ summary: { text: 'fire' } }) as never,
      mockRes,
    );

    expect(alertManager).not.toHaveBeenCalled();
    expect(statusSpy).toHaveBeenCalledWith(400);
  });
});
