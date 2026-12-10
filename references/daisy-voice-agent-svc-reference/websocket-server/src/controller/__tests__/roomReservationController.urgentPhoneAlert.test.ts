/* global beforeEach, describe, expect, it, jest */
import { RoomReservationController } from '@/controller/roomReservationController';
import { CustomRequest } from '@/customheaderTypes/express';
import { UrgentAlertService } from '@/services/escalation/urgentAlertService';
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
const HOTEL = { id: HOTEL_ID, name: 'The 1850 Hotel' };
const CONFIGURATION = {
  call_forwarding_configuration: { urgent_alert: { enabled: true } },
};

describe('RoomReservationController urgent phone alert', () => {
  let controller: RoomReservationController;
  let start: jest.Mock;
  let jsonSpy: jest.Mock;
  let statusSpy: jest.Mock;
  let mockRes: Response;

  beforeEach(() => {
    jsonSpy = jest.fn();
    statusSpy = jest.fn().mockReturnValue({ json: jsonSpy, send: jest.fn() });
    mockRes = { status: statusSpy } as unknown as Response;
    start = jest
      .fn()
      .mockResolvedValue({ success: true, started: true, alert_id: 'a-1' });

    controller = new RoomReservationController(
      {} as unknown as RoomReservationService,
      undefined,
      {
        getHotelById: jest.fn().mockResolvedValue(HOTEL),
      } as unknown as HotelService,
      {
        getHotelConfigurationByHotelId: jest
          .fn()
          .mockResolvedValue(CONFIGURATION),
      } as unknown as HotelConfigurationService,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { start } as unknown as Pick<UrgentAlertService, 'start'>,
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

  it('starts the alert for this call with the guest details', async () => {
    await controller.sendUrgentPhoneAlert(
      request({
        summary: ' Guest locked out, door code not working ',
        guest_name: 'Jane Guest',
        room: '308',
        transfer_attempted: true,
      }) as never,
      mockRes,
    );

    expect(start).toHaveBeenCalledWith(HOTEL, CONFIGURATION, {
      sessionId: SESSION_ID,
      sessionType: 'CALL',
      callerNumber: CALLER,
      summary: 'Guest locked out, door code not working',
      guestName: 'Jane Guest',
      room: '308',
      transferAttempted: true,
    });
    expect(statusSpy).toHaveBeenCalledWith(200);
    expect(jsonSpy).toHaveBeenCalledWith({
      success: true,
      started: true,
      alert_id: 'a-1',
    });
  });

  it('treats a missing transfer_attempted as false and skips empty details', async () => {
    await controller.sendUrgentPhoneAlert(
      request({ summary: 'Locked out', guest_name: '', room: null }) as never,
      mockRes,
    );

    expect(start).toHaveBeenCalledWith(
      HOTEL,
      CONFIGURATION,
      expect.objectContaining({
        guestName: undefined,
        room: undefined,
        transferAttempted: false,
      }),
    );
  });

  it('answers a refusal as a 200 the agent can act on', async () => {
    start.mockResolvedValue({
      success: true,
      started: false,
      reason: 'not_enabled',
    });

    await controller.sendUrgentPhoneAlert(
      request({ summary: 'Locked out' }) as never,
      mockRes,
    );

    expect(statusSpy).toHaveBeenCalledWith(200);
    expect(jsonSpy).toHaveBeenCalledWith({
      success: true,
      started: false,
      reason: 'not_enabled',
    });
  });

  it.each([
    {},
    { summary: '' },
    { summary: 'Locked out', room: 'x'.repeat(41) },
  ])('rejects %j without starting anything', async (body) => {
    await controller.sendUrgentPhoneAlert(request(body) as never, mockRes);

    expect(start).not.toHaveBeenCalled();
    expect(statusSpy).toHaveBeenCalledWith(400);
  });
});
