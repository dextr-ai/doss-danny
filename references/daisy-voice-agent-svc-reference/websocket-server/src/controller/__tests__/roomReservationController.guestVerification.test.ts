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
import { InvoiceDeliveryService } from '@/services/doorLock/invoiceDeliveryService';
import { EmergencyPhoneAlertService } from '@/services/escalation/emergencyPhoneAlertService';
import { LoyalGuestService } from '@/services/guestLoyalty/loyalGuestService';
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
const CONFIGURATION = { door_lock_config: { guest_verification: 'sms_code' } };

describe('RoomReservationController guest verification', () => {
  let controller: RoomReservationController;
  let getHotelById: jest.Mock;
  let getHotelConfigurationByHotelId: jest.Mock;
  let sendCode: jest.Mock;
  let checkCode: jest.Mock;
  let sendDoorCode: jest.Mock;
  let sendInvoice: jest.Mock;
  let jsonSpy: jest.Mock;
  let statusSpy: jest.Mock;
  let mockRes: Response;

  beforeEach(() => {
    jsonSpy = jest.fn();
    statusSpy = jest.fn().mockReturnValue({ json: jsonSpy, send: jest.fn() });
    mockRes = { status: statusSpy } as unknown as Response;
    getHotelById = jest.fn().mockResolvedValue(HOTEL);
    getHotelConfigurationByHotelId = jest.fn().mockResolvedValue(CONFIGURATION);
    sendCode = jest.fn().mockResolvedValue({
      success: true,
      verification_id: 'v-1',
      expires_in_minutes: 10,
    });
    checkCode = jest.fn().mockResolvedValue({ success: true });
    sendDoorCode = jest.fn().mockResolvedValue({
      success: true,
      channel: 'email',
      sent_to: 'a•••@laura2.com',
      door_codes_sent: 1,
    });
    sendInvoice = jest.fn().mockResolvedValue({
      success: true,
      sent_to: 'a•••@laura2.com',
      invoice: 'existing',
    });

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
      {
        sendCode,
        checkCode,
        verifiedReservationId: jest.fn(),
      } as unknown as GuestVerificationService,
      {} as unknown as EmergencyPhoneAlertService,
      { sendDoorCode } as unknown as DoorCodeDeliveryService,
      {} as unknown as CloudbedsGuestUpdateService,
      {} as unknown as LoyalGuestService,
      { sendInvoice } as unknown as InvoiceDeliveryService,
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
    } as unknown as CustomRequest;
  }

  describe('sendGuestVerification', () => {
    it("sends a code for the booking and the caller's name, on this call", async () => {
      await controller.sendGuestVerification(
        request({
          booking_id: 6098484913491,
          customer_name: ' Ada Lovelace ',
        }) as never,
        mockRes,
      );

      expect(sendCode).toHaveBeenCalledWith(HOTEL, CONFIGURATION, {
        sessionId: SESSION_ID,
        sessionType: 'CALL',
        bookingId: '6098484913491',
        customerName: 'Ada Lovelace',
        channel: 'sms',
        purpose: 'door_code',
      });
      expect(statusSpy).toHaveBeenCalledWith(200);
      expect(jsonSpy).toHaveBeenCalledWith({
        success: true,
        verification_id: 'v-1',
        expires_in_minutes: 10,
      });
    });

    it.each([
      ['email', 'email'],
      [' Email ', 'email'],
      ['SMS', 'sms'],
      ['', 'sms'],
      [null, 'sms'],
    ])('reads channel %p as %s', async (channel, expected) => {
      await controller.sendGuestVerification(
        request({
          booking_id: '1',
          customer_name: 'Ada Lovelace',
          channel,
        }) as never,
        mockRes,
      );

      expect(sendCode.mock.calls[0][2]).toMatchObject({ channel: expected });
    });

    it.each([
      ['invoice', 'invoice'],
      [' Invoice ', 'invoice'],
      [' VERIFY ', 'verify'],
      ['door_code', 'door_code'],
      ['', 'door_code'],
      [null, 'door_code'],
    ])('reads purpose %p as %s', async (purpose, expected) => {
      await controller.sendGuestVerification(
        request({
          booking_id: '1',
          customer_name: 'Ada Lovelace',
          purpose,
        }) as never,
        mockRes,
      );

      expect(sendCode.mock.calls[0][2]).toMatchObject({ purpose: expected });
    });

    it('is a 400 with a purpose that is not door_code, invoice or verify', async () => {
      await controller.sendGuestVerification(
        request({
          booking_id: '1',
          customer_name: 'Ada Lovelace',
          purpose: 'receipt',
        }) as never,
        mockRes,
      );

      expect(statusSpy).toHaveBeenCalledWith(400);
      expect(sendCode).not.toHaveBeenCalled();
    });

    it('is a 400 with a channel that is neither sms nor email', async () => {
      await controller.sendGuestVerification(
        request({
          booking_id: '1',
          customer_name: 'Ada Lovelace',
          channel: 'whatsapp',
        }) as never,
        mockRes,
      );

      expect(statusSpy).toHaveBeenCalledWith(400);
      expect(sendCode).not.toHaveBeenCalled();
    });

    it.each([
      ['email', 'someone@else.example'],
      ['guest_email', 'someone@else.example'],
      ['recipient', 'someone@else.example'],
      ['phone_number', '+447700900123'],
      ['to', '+447700900123'],
    ])(
      'passes on a %s field that tries to say where the code goes, so the service refuses it',
      async (field, value) => {
        await controller.sendGuestVerification(
          request({
            booking_id: '1',
            customer_name: 'Ada Lovelace',
            channel: 'email',
            [field]: value,
          }) as never,
          mockRes,
        );

        expect(sendCode.mock.calls[0][2]).toMatchObject({
          requestedDestinationField: field,
        });
      },
    );

    it("doesn't take the session's own numbers, or a blank field, as a destination", async () => {
      await controller.sendGuestVerification(
        request({
          booking_id: '1',
          customer_name: 'Ada Lovelace',
          caller_phone_number: '+18285550123',
          assistant_phone_number: '+18284922299',
          email: '',
          phone_number: null,
        }) as never,
        mockRes,
      );

      expect(
        sendCode.mock.calls[0][2].requestedDestinationField,
      ).toBeUndefined();
    });

    it('upper-cases a Daisy BK id', async () => {
      await controller.sendGuestVerification(
        request({
          booking_id: 'bk12345',
          customer_name: 'Ada Lovelace',
        }) as never,
        mockRes,
      );

      expect(sendCode.mock.calls[0][2]).toMatchObject({ bookingId: 'BK12345' });
    });

    it('answers a refusal as a 200 the agent can act on', async () => {
      sendCode.mockResolvedValue({
        success: false,
        reason: 'no_mobile_on_reservation',
      });

      await controller.sendGuestVerification(
        request({ booking_id: '1', customer_name: 'Ada Lovelace' }) as never,
        mockRes,
      );

      expect(statusSpy).toHaveBeenCalledWith(200);
      expect(jsonSpy).toHaveBeenCalledWith({
        success: false,
        reason: 'no_mobile_on_reservation',
      });
    });

    it('passes no configuration for a hotel on another PMS', async () => {
      getHotelById.mockResolvedValue({
        ...HOTEL,
        pms_provider: PmsProvider.HOSTAWAY,
      });

      await controller.sendGuestVerification(
        request({ booking_id: '1', customer_name: 'Ada Lovelace' }) as never,
        mockRes,
      );

      expect(getHotelConfigurationByHotelId).not.toHaveBeenCalled();
      expect(sendCode.mock.calls[0][1]).toBeNull();
    });

    it.each([
      ['no booking_id', { customer_name: 'Ada Lovelace' }],
      ['no customer_name', { booking_id: '1' }],
      ['a first name only', { booking_id: '1', customer_name: 'Ada' }],
    ])('is a 400 with %s', async (_case, body) => {
      await controller.sendGuestVerification(request(body) as never, mockRes);

      expect(statusSpy).toHaveBeenCalledWith(400);
      expect(sendCode).not.toHaveBeenCalled();
    });
  });

  describe("the session's type", () => {
    it.each(['SMS', 'CHAT', 'EMAIL'])(
      'is passed to every step of the check, for the service to decide (%s)',
      async (sessionType) => {
        await controller.sendGuestVerification(
          request(
            { booking_id: '1', customer_name: 'Ada Lovelace' },
            sessionType,
          ) as never,
          mockRes,
        );
        await controller.checkGuestVerification(
          request(
            { verification_id: 'v-1', code: '482915' },
            sessionType,
          ) as never,
          mockRes,
        );
        await controller.sendDoorCodeToGuest(
          request({ verification_id: 'v-1' }, sessionType) as never,
          mockRes,
        );

        expect(sendCode.mock.calls[0][2]).toMatchObject({ sessionType });
        expect(checkCode.mock.calls[0][2]).toMatchObject({ sessionType });
        expect(sendDoorCode.mock.calls[0][2]).toMatchObject({ sessionType });
      },
    );
  });

  describe('checkGuestVerification', () => {
    it('checks the code read back for the verification sent on this call', async () => {
      await controller.checkGuestVerification(
        request({ verification_id: ' v-1 ', code: '123 456' }) as never,
        mockRes,
      );

      expect(getHotelConfigurationByHotelId).toHaveBeenCalledWith(HOTEL_ID);
      expect(checkCode).toHaveBeenCalledWith(HOTEL, CONFIGURATION, {
        sessionId: SESSION_ID,
        sessionType: 'CALL',
        verificationId: 'v-1',
        code: '123 456',
      });
      expect(jsonSpy).toHaveBeenCalledWith({ success: true });
    });

    it('takes a code a voice tool sent as a number', async () => {
      await controller.checkGuestVerification(
        request({ verification_id: 'v-1', code: 482915 }) as never,
        mockRes,
      );

      expect(checkCode.mock.calls[0][2]).toEqual({
        sessionId: SESSION_ID,
        sessionType: 'CALL',
        verificationId: 'v-1',
        code: '482915',
      });
    });

    it('passes a partial number through as it is, so the service can ask again', async () => {
      await controller.checkGuestVerification(
        request({ verification_id: 'v-1', code: 4829 }) as never,
        mockRes,
      );

      expect(checkCode.mock.calls[0][2]).toMatchObject({ code: '4829' });
    });

    it('answers a wrong code as a 200 with the tries left', async () => {
      checkCode.mockResolvedValue({
        success: false,
        reason: 'wrong_code',
        attempts_left: 1,
      });

      await controller.checkGuestVerification(
        request({ verification_id: 'v-1', code: '000000' }) as never,
        mockRes,
      );

      expect(statusSpy).toHaveBeenCalledWith(200);
      expect(jsonSpy).toHaveBeenCalledWith({
        success: false,
        reason: 'wrong_code',
        attempts_left: 1,
      });
    });

    it.each([
      ['no code', { verification_id: 'v-1' }],
      ['no verification_id', { code: '482915' }],
      ['a blank verification_id', { verification_id: ' ', code: '482915' }],
    ])('is a 400 with %s', async (_case, body) => {
      await controller.checkGuestVerification(request(body) as never, mockRes);

      expect(statusSpy).toHaveBeenCalledWith(400);
      expect(checkCode).not.toHaveBeenCalled();
    });
  });
  describe('sendDoorCodeToGuest', () => {
    it('sends the door code for the check this call passed, by the channel asked for', async () => {
      await controller.sendDoorCodeToGuest(
        request({
          verification_id: ' v-1 ',
          channel: 'Email',
          customer_name: ' Ada Lovelace ',
        }) as never,
        mockRes,
      );

      expect(getHotelConfigurationByHotelId).toHaveBeenCalledWith(HOTEL_ID);
      expect(sendDoorCode).toHaveBeenCalledWith(HOTEL, CONFIGURATION, {
        sessionId: SESSION_ID,
        sessionType: 'CALL',
        verificationId: 'v-1',
        channel: 'email',
        send: 'door_code',
        customerName: 'Ada Lovelace',
      });
      expect(statusSpy).toHaveBeenCalledWith(200);
      expect(jsonSpy).toHaveBeenCalledWith({
        success: true,
        channel: 'email',
        sent_to: 'a•••@laura2.com',
        door_codes_sent: 1,
      });
    });

    it('defaults to a text, without a name', async () => {
      await controller.sendDoorCodeToGuest(
        request({
          verification_id: 'v-1',
          channel: '',
          customer_name: '',
        }) as never,
        mockRes,
      );

      expect(sendDoorCode.mock.calls[0][2]).toEqual({
        sessionId: SESSION_ID,
        sessionType: 'CALL',
        verificationId: 'v-1',
        channel: 'sms',
        send: 'door_code',
      });
    });

    it('passes on send: parking_link, to send the parking link instead', async () => {
      await controller.sendDoorCodeToGuest(
        request({ verification_id: 'v-1', send: ' Parking_Link ' }) as never,
        mockRes,
      );

      expect(sendDoorCode.mock.calls[0][2]).toMatchObject({
        verificationId: 'v-1',
        send: 'parking_link',
      });
    });

    it('passes on a field that tries to say where the code goes', async () => {
      await controller.sendDoorCodeToGuest(
        request({
          verification_id: 'v-1',
          channel: 'email',
          email_address: 'someone@else.example',
        }) as never,
        mockRes,
      );

      expect(sendDoorCode.mock.calls[0][2]).toMatchObject({
        requestedDestinationField: 'email_address',
      });
    });

    it('answers a refusal as a 200 the agent can act on', async () => {
      sendDoorCode.mockResolvedValue({
        success: false,
        reason: 'not_verified',
      });

      await controller.sendDoorCodeToGuest(
        request({ verification_id: 'v-1' }) as never,
        mockRes,
      );

      expect(statusSpy).toHaveBeenCalledWith(200);
      expect(jsonSpy).toHaveBeenCalledWith({
        success: false,
        reason: 'not_verified',
      });
    });

    it('passes no configuration for a hotel on another PMS', async () => {
      getHotelById.mockResolvedValue({
        ...HOTEL,
        pms_provider: PmsProvider.HOSTAWAY,
      });

      await controller.sendDoorCodeToGuest(
        request({ verification_id: 'v-1' }) as never,
        mockRes,
      );

      expect(getHotelConfigurationByHotelId).not.toHaveBeenCalled();
      expect(sendDoorCode.mock.calls[0][1]).toBeNull();
    });

    it.each([
      ['no verification_id', {}],
      ['a blank verification_id', { verification_id: ' ' }],
      ['an unknown channel', { verification_id: 'v-1', channel: 'fax' }],
      ['an unknown send', { verification_id: 'v-1', send: 'wifi_password' }],
    ])('is a 400 with %s', async (_case, body) => {
      await controller.sendDoorCodeToGuest(request(body) as never, mockRes);

      expect(statusSpy).toHaveBeenCalledWith(400);
      expect(sendDoorCode).not.toHaveBeenCalled();
    });
  });

  describe('sendInvoiceToGuest', () => {
    it('sends the invoice for the check this call passed, naming no destination', async () => {
      await controller.sendInvoiceToGuest(
        request({
          verification_id: ' v-1 ',
          customer_name: 'Ada Lovelace',
        }) as never,
        mockRes,
      );

      expect(getHotelConfigurationByHotelId).toHaveBeenCalledWith(HOTEL_ID);
      expect(sendInvoice).toHaveBeenCalledWith(HOTEL, CONFIGURATION, {
        sessionId: SESSION_ID,
        sessionType: 'CALL',
        verificationId: 'v-1',
      });
      expect(statusSpy).toHaveBeenCalledWith(200);
      expect(jsonSpy).toHaveBeenCalledWith({
        success: true,
        sent_to: 'a•••@laura2.com',
        invoice: 'existing',
      });
    });

    it.each([
      ['email', 'someone@else.example'],
      ['email_address', 'someone@else.example'],
      ['recipient', 'someone@else.example'],
      ['to', 'someone@else.example'],
      ['send_to', '+447700900123'],
    ])(
      'passes on a %s field that tries to say where the invoice goes, so the service refuses it',
      async (field, value) => {
        await controller.sendInvoiceToGuest(
          request({ verification_id: 'v-1', [field]: value }) as never,
          mockRes,
        );

        expect(sendInvoice.mock.calls[0][2]).toMatchObject({
          requestedDestinationField: field,
        });
      },
    );

    it("doesn't take the session's own numbers, or a blank field, as a destination", async () => {
      await controller.sendInvoiceToGuest(
        request({
          verification_id: 'v-1',
          caller_phone_number: '+18285550123',
          assistant_phone_number: '+18284922299',
          email: ' ',
        }) as never,
        mockRes,
      );

      expect(
        sendInvoice.mock.calls[0][2].requestedDestinationField,
      ).toBeUndefined();
    });

    it('answers a refusal as a 200 the agent can act on', async () => {
      sendInvoice.mockResolvedValue({
        success: false,
        reason: 'not_checked_out',
      });

      await controller.sendInvoiceToGuest(
        request({ verification_id: 'v-1' }) as never,
        mockRes,
      );

      expect(statusSpy).toHaveBeenCalledWith(200);
      expect(jsonSpy).toHaveBeenCalledWith({
        success: false,
        reason: 'not_checked_out',
      });
    });

    it('passes no configuration for a hotel on another PMS', async () => {
      getHotelById.mockResolvedValue({
        ...HOTEL,
        pms_provider: PmsProvider.HOSTAWAY,
      });

      await controller.sendInvoiceToGuest(
        request({ verification_id: 'v-1' }) as never,
        mockRes,
      );

      expect(getHotelConfigurationByHotelId).not.toHaveBeenCalled();
      expect(sendInvoice.mock.calls[0][1]).toBeNull();
    });

    it.each([
      ['no verification_id', {}],
      ['a blank verification_id', { verification_id: ' ' }],
      ['a verification_id that is not text', { verification_id: 12 }],
    ])('is a 400 with %s', async (_case, body) => {
      await controller.sendInvoiceToGuest(request(body) as never, mockRes);

      expect(statusSpy).toHaveBeenCalledWith(400);
      expect(sendInvoice).not.toHaveBeenCalled();
    });
  });
});
