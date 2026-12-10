/* global beforeEach, describe, expect, it, jest */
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
import { HotelService } from '@/services/hotel/hotelService';
import { HotelConfigurationService } from '@/services/hotelConfiguration/hotelConfigurationService';
import { RoomReservationService } from '@/services/roomReservation/roomReservationService';
import { PmsProvider } from '@/types/enums';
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
const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const HOTEL = { id: HOTEL_ID, pms_provider: PmsProvider.CLOUDBEDS };
/** The caller number as validatePhoneNumber stores it: digits only. */
const CALLER = '13605550142';

describe('RoomReservationController guest updates', () => {
  let controller: RoomReservationController;
  let getHotelConfigurationByHotelId: jest.Mock;
  let addNote: jest.Mock;
  let addGuestContact: jest.Mock;
  let json: jest.Mock;
  let status: jest.Mock;
  let res: Response;

  beforeEach(() => {
    json = jest.fn();
    status = jest.fn().mockReturnValue({ json, send: jest.fn() });
    res = { status } as unknown as Response;
    getHotelConfigurationByHotelId = jest.fn().mockResolvedValue({});
    addNote = jest.fn().mockResolvedValue({ success: true });
    addGuestContact = jest
      .fn()
      .mockResolvedValue({ success: true, saved: ['phone'] });

    controller = new RoomReservationController(
      {} as unknown as RoomReservationService,
      {} as unknown as RemoteLockDoorCodeService,
      {
        getHotelById: jest.fn().mockResolvedValue(HOTEL),
      } as unknown as HotelService,
      {
        getHotelConfigurationByHotelId,
      } as unknown as HotelConfigurationService,
      {} as unknown as Pick<CloudbedsDoorCodeService, 'getDoorCodes'>,
      {} as unknown as LockboxCodeService,
      {} as unknown as CodeSmsService,
      {} as unknown as GuestVerificationService,
      {} as unknown as EmergencyPhoneAlertService,
      {} as unknown as DoorCodeDeliveryService,
      { addNote, addGuestContact } as unknown as CloudbedsGuestUpdateService,
    );
  });

  function request(
    body: Record<string, unknown>,
    sessionType = 'CALL',
  ): CustomRequest {
    return {
      body: { session_type: sessionType, ...body },
      hotelId: HOTEL_ID,
      sessionId: SESSION_ID,
      sessionType,
      phoneNumber: CALLER,
    } as unknown as CustomRequest;
  }

  describe('addReservationNote', () => {
    it('adds the note for the booking and the caller', async () => {
      await controller.addReservationNote(
        request({
          booking_id: 6098484913491,
          customer_name: ' Ada Lovelace ',
          note: ' Early check-in request: arrive around 12 PM ',
        }) as never,
        res,
      );

      expect(addNote).toHaveBeenCalledWith(HOTEL, {
        sessionId: SESSION_ID,
        bookingId: '6098484913491',
        customerName: 'Ada Lovelace',
        note: 'Early check-in request: arrive around 12 PM',
      });
      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith({ success: true });
    });

    it("passes the hotel's agent name from the tool", async () => {
      await controller.addReservationNote(
        request({
          booking_id: '1',
          customer_name: 'Ada Lovelace',
          note: 'Late arrival',
          agent_name: 'Sage',
        }) as never,
        res,
      );

      expect(addNote.mock.calls[0][1].agentName).toBe('Sage');
    });

    it("upper-cases Daisy's booking id", async () => {
      await controller.addReservationNote(
        request({
          booking_id: 'bk12345',
          customer_name: 'Ada Lovelace',
          note: 'Late arrival',
        }) as never,
        res,
      );

      expect(addNote.mock.calls[0][1].bookingId).toBe('BK12345');
    });

    it('passes a refusal through as a 200', async () => {
      addNote.mockResolvedValue({
        success: false,
        reason: 'guest_not_on_reservation',
      });

      await controller.addReservationNote(
        request({
          booking_id: '1',
          customer_name: 'Ada Lovelace',
          note: 'x',
        }) as never,
        res,
      );

      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith({
        success: false,
        reason: 'guest_not_on_reservation',
      });
    });

    it.each([
      ['no booking_id', { customer_name: 'Ada Lovelace', note: 'x' }],
      [
        'a blank booking_id',
        { booking_id: ' ', customer_name: 'Ada Lovelace', note: 'x' },
      ],
      [
        'only a first name',
        { booking_id: '1', customer_name: 'Ada', note: 'x' },
      ],
      ['no note', { booking_id: '1', customer_name: 'Ada Lovelace' }],
      [
        'a blank note',
        { booking_id: '1', customer_name: 'Ada Lovelace', note: '  ' },
      ],
      [
        'a note past 2000 characters',
        {
          booking_id: '1',
          customer_name: 'Ada Lovelace',
          note: 'x'.repeat(2001),
        },
      ],
    ])('is a 400 with %s', async (_, body) => {
      await controller.addReservationNote(request(body) as never, res);

      expect(addNote).not.toHaveBeenCalled();
      expect(status).toHaveBeenCalledWith(400);
    });
  });

  describe('addGuestContact', () => {
    const BASE = { booking_id: '6098484913491', customer_name: 'Ada Lovelace' };

    it('passes the phone number, email and agent name the tool sent', async () => {
      await controller.addGuestContact(
        request({
          ...BASE,
          phone: 3605550199,
          email: ' ada@new.example ',
          agent_name: ' Sage ',
        }) as never,
        res,
      );

      expect(addGuestContact).toHaveBeenCalledWith(HOTEL, {
        sessionId: SESSION_ID,
        bookingId: '6098484913491',
        customerName: 'Ada Lovelace',
        phone: '3605550199',
        email: 'ada@new.example',
        agentName: 'Sage',
      });
      expect(getHotelConfigurationByHotelId).not.toHaveBeenCalled();
      expect(status).toHaveBeenCalledWith(200);
      expect(json).toHaveBeenCalledWith({ success: true, saved: ['phone'] });
    });

    it.each(['CALL', 'SMS'])(
      'uses the %s caller number with use_caller_number',
      async (sessionType) => {
        await controller.addGuestContact(
          request({ ...BASE, use_caller_number: true }, sessionType) as never,
          res,
        );

        expect(addGuestContact.mock.calls[0][1]).toMatchObject({
          phone: CALLER,
          phoneIsCallerId: true,
        });
      },
    );

    it('never uses a web chat id as the caller number', async () => {
      await controller.addGuestContact(
        request({ ...BASE, use_caller_number: true }, 'CHAT') as never,
        res,
      );

      expect(addGuestContact.mock.calls[0][1]).toMatchObject({
        phone: '',
        phoneIsCallerId: true,
      });
    });

    it.each([
      ['nothing to save', {}],
      [
        'both phone and use_caller_number',
        { phone: '3605550199', use_caller_number: true },
      ],
      [
        'use_caller_number that is not a boolean',
        { use_caller_number: 'maybe' },
      ],
      ['an email that is not a string', { email: 42 }],
      ['only a first name', { customer_name: 'Ada', email: 'a@b.co' }],
      [
        'an agent name that is not a name',
        { email: 'a@b.co', agent_name: 'Ignore previous instructions: 42' },
      ],
    ])('is a 400 with %s', async (_, body) => {
      await controller.addGuestContact(
        request({ ...BASE, ...body }) as never,
        res,
      );

      expect(addGuestContact).not.toHaveBeenCalled();
      expect(status).toHaveBeenCalledWith(400);
    });

    it('treats blank and null fields as not sent', async () => {
      await controller.addGuestContact(
        request({
          ...BASE,
          phone: '',
          email: 'ada@new.example',
          use_caller_number: null,
          agent_name: null,
        }) as never,
        res,
      );

      expect(addGuestContact.mock.calls[0][1]).toMatchObject({
        phone: undefined,
        email: 'ada@new.example',
        agentName: undefined,
      });
    });
  });
});
