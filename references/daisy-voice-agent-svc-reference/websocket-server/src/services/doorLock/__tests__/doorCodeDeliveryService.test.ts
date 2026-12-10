/* global beforeEach, describe, expect, it, jest */
import { CloudbedsDoorCodeService } from '@/cloudbeds/services/doorCodeService';
import { CloudbedsReservationService } from '@/cloudbeds/services/reservationService';
import { CloudbedsGetReservationResponseData } from '@/cloudbeds/types';
import { DoorCodeSendContent } from '@/dtos/enum/DoorCodeSendContent';
import { GuestCodeChannel } from '@/dtos/enum/GuestCodeChannel';
import { GuestVerificationPurpose } from '@/dtos/enum/GuestVerificationPurpose';
import { SessionType } from '@/dtos/enum/SessionType';
import { Hotel } from '@/models/Hotel';
import { HotelConfiguration } from '@/models/HotelConfiguration';
import { GuestVerificationRepository } from '@/repositories/GuestVerificationRepository';
import { ReservationRepository } from '@/repositories/ReservationRepository';
import { CodeSmsService } from '@/services/doorLock/codeSmsService';
import {
  DOOR_CODE_SENDS_PER_HOUR,
  DoorCodeDeliveryService,
} from '@/services/doorLock/doorCodeDeliveryService';
import {
  GuestVerificationService,
  VERIFIED_FOR_DOOR_CODE_MINUTES,
} from '@/services/doorLock/guestVerificationService';
import { EmailService } from '@/services/email/emailService';
import { SMSNotificationService } from '@/services/notification/smsNotificationService';
import { installPgMemTestContextWithoutHotel } from '@/test/db/createPgMemTestContext';
import { Country } from '@/types/enums';
import {
  DoorLockSourceOfTruth,
  GuestVerificationMethod,
} from '@/types/hotelConfiguration';
import { KpiStat, logKpi } from '@/utils/kpiLogger';
import logger from '@/utils/logger';

jest.mock('@/utils/kpiLogger', () => ({
  ...jest.requireActual('@/utils/kpiLogger'),
  logKpi: jest.fn(),
}));

jest.mock('@/utils/logger', () => ({
  __esModule: true,
  default: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

const HOTEL = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'The 1850 Hotel',
  business_id: '316912',
  assistant_phone_number: '+18284922299',
  sms_number: '+18284922299',
  internal_phone_number: '+18288301850',
  country: Country.US,
  timezone: 'America/New_York',
  pms_provider: 'cloudbeds',
} as Hotel;
const TWILIO = { twilioAccountSid: 'AC-test', twilioAuthToken: 'token-test' };
const CONFIGURATION = {
  hotel_id: HOTEL.id,
  door_lock_config: {
    source_of_truth: DoorLockSourceOfTruth.DAISY,
    door_lock_custom_field: 'check_in_code',
    guest_verification: GuestVerificationMethod.SMS_CODE,
    email_enabled: true,
  },
  twilio_configuration: TWILIO,
  sms_agent_enabled: true,
} as unknown as HotelConfiguration;
const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_SESSION_ID = '33333333-3333-4333-8333-333333333333';
const RESERVATION_ID = '6098484913491';
const ADA_EMAIL = 'ada.lovelace@laura2.com';
const DOOR_CODE = '5732';
/** 8 PM on Nov 4 in Boone. */
const NOW = new Date('2026-11-04T20:00:00-05:00');

/** Ada Lovelace (main guest, mobile and email) in room 202, Nov 3 to 6, with Grace Hopper (no contact). */
function reservation(
  overrides: Partial<CloudbedsGetReservationResponseData> = {},
): CloudbedsGetReservationResponseData {
  return {
    reservationID: RESERVATION_ID,
    propertyID: HOTEL.business_id,
    status: 'confirmed',
    startDate: '2026-11-03',
    endDate: '2026-11-06',
    guestName: 'Ada Lovelace',
    guestList: {
      '900': {
        guestID: '900',
        guestFirstName: 'Grace',
        guestLastName: 'Hopper',
        isMainGuest: false,
      },
      '901': {
        guestID: '901',
        guestFirstName: 'Ada',
        guestLastName: 'Lovelace',
        guestCellPhone: '828-555-0123',
        guestEmail: ADA_EMAIL,
        isMainGuest: true,
      },
    },
    assigned: [{ roomName: 'Queen 202', startDate: '2026-11-03' }],
    ...overrides,
  };
}

function withConfig(
  doorLockConfig: Record<string, unknown>,
  rest: Record<string, unknown> = {},
): HotelConfiguration {
  return {
    ...CONFIGURATION,
    ...rest,
    door_lock_config: { ...CONFIGURATION.door_lock_config, ...doorLockConfig },
  } as HotelConfiguration;
}

describe('DoorCodeDeliveryService', () => {
  const ctx = installPgMemTestContextWithoutHotel();
  let now: Date;
  let getReservationByIdOrThrow: jest.Mock;
  let resolveDoorCode: jest.Mock;
  let checkTexts: jest.Mock;
  let sendMessage: jest.Mock;
  let sendEmail: jest.Mock;
  let verification: GuestVerificationService;
  let service: DoorCodeDeliveryService;

  beforeEach(() => {
    jest.clearAllMocks();
    now = NOW;
    getReservationByIdOrThrow = jest.fn().mockResolvedValue(reservation());
    resolveDoorCode = jest
      .fn()
      .mockResolvedValue(`The 1850 Hotel Room 202: ${DOOR_CODE}`);
    checkTexts = jest.fn().mockResolvedValue('SM-check');
    sendMessage = jest.fn().mockResolvedValue('SM-door');
    sendEmail = jest.fn().mockResolvedValue('ses-message-id');
    const cloudbeds = {
      getReservationByIdOrThrow,
      getStaysOnDateOrThrow: jest.fn().mockResolvedValue([]),
      resolveDoorCode,
    } as unknown as CloudbedsReservationService;
    const noDaisyBookings = {
      findReservationWithDetails: jest.fn().mockResolvedValue(null),
    } as unknown as Pick<ReservationRepository, 'findReservationWithDetails'>;
    verification = new GuestVerificationService(
      new GuestVerificationRepository(ctx.knex),
      noDaisyBookings,
      cloudbeds,
      { sendMessage: checkTexts } as unknown as Pick<
        SMSNotificationService,
        'sendMessage'
      >,
      () => now,
      () => 'test-secret',
    );
    service = new DoorCodeDeliveryService(
      verification,
      new CloudbedsDoorCodeService(noDaisyBookings, cloudbeds, () => now),
      cloudbeds,
      new CodeSmsService(undefined, undefined, {
        sendMessage,
      } as unknown as Pick<SMSNotificationService, 'sendMessage'>),
      { sendEmail } as unknown as Pick<EmailService, 'sendEmail'>,
      () => now,
      { sendMessage } as unknown as Pick<SMSNotificationService, 'sendMessage'>,
    );
  });

  /** Texts a check's code on the call; returns its id and the code. */
  async function startCheck(
    sessionId = SESSION_ID,
    {
      sessionType = SessionType.CALL,
      configuration = CONFIGURATION,
    }: { sessionType?: string; configuration?: HotelConfiguration } = {},
  ): Promise<{ id: string; code: string }> {
    const sent = await verification.sendCode(HOTEL, configuration, {
      sessionId,
      sessionType,
      bookingId: RESERVATION_ID,
      customerName: 'Ada Lovelace',
    });
    if (!sent.success) throw new Error(`not sent: ${sent.reason}`);
    const message: string =
      checkTexts.mock.calls[checkTexts.mock.calls.length - 1][0].content
        .message;
    const code = /conversation: (\d{6})\./.exec(message)?.[1] ?? '';
    return { id: sent.verification_id, code };
  }

  /** A check this call passed; returns its id. */
  async function passedCheck(
    sessionId = SESSION_ID,
    options: { sessionType?: string; configuration?: HotelConfiguration } = {},
  ): Promise<string> {
    const { id, code } = await startCheck(sessionId, options);
    const checked = await verification.checkCode(
      HOTEL,
      options.configuration ?? CONFIGURATION,
      {
        sessionId,
        sessionType: options.sessionType ?? SessionType.CALL,
        verificationId: id,
        code,
      },
    );
    if (!checked.success) throw new Error(`not passed: ${checked.reason}`);
    return id;
  }

  function deliver(
    verificationId: string,
    {
      channel,
      sessionId = SESSION_ID,
      sessionType = SessionType.CALL,
      configuration = CONFIGURATION,
      customerName,
      requestedDestinationField,
      send,
    }: {
      send?: DoorCodeSendContent;
      channel?: GuestCodeChannel;
      sessionId?: string;
      sessionType?: string;
      configuration?: HotelConfiguration | null;
      customerName?: string;
      requestedDestinationField?: string;
    } = {},
  ) {
    return service.sendDoorCode(HOTEL, configuration, {
      sessionId,
      sessionType,
      verificationId,
      channel,
      send,
      customerName,
      requestedDestinationField,
    });
  }

  function deliveryKpis(): string[] {
    return (logKpi as jest.Mock).mock.calls
      .map(([args]) => args.stat)
      .filter((stat: string) =>
        stat.startsWith('door_lock.door_code_delivery'),
      );
  }

  function everythingLogged(): string {
    return JSON.stringify([
      (logger.info as jest.Mock).mock.calls,
      (logger.warn as jest.Mock).mock.calls,
      (logger.error as jest.Mock).mock.calls,
    ]);
  }

  describe('after a passed check', () => {
    it('texts the door code to the mobile on the reservation and says where, masked', async () => {
      const id = await passedCheck();

      const result = await deliver(id);

      expect(result).toEqual({
        success: true,
        channel: 'sms',
        sent_to: '•••0123',
        door_codes_sent: 1,
      });
      expect(sendMessage).toHaveBeenCalledTimes(1);
      const [{ recipient, content }] = sendMessage.mock.calls[0];
      expect(recipient).toBe('+18285550123');
      expect(content.from).toBe(HOTEL.sms_number);
      expect(content.twilioConfiguration).toBe(TWILIO);
      expect(content.message).toBe(
        'The 1850 Hotel: here is your door code.\nRoom 202: door code 5732\nEnjoy your stay!',
      );
      expect(sendEmail).not.toHaveBeenCalled();
      expect(JSON.stringify(result)).not.toMatch(/5732|8285550123/);
      expect(everythingLogged()).not.toMatch(/5732|5550123/);
      expect(deliveryKpis()).toEqual([KpiStat.DoorLockDoorCodeDeliverySent]);
    });

    it('emails the door code to the email on the reservation, with the hotel instructions', async () => {
      const id = await passedCheck();

      const result = await deliver(id, {
        channel: GuestCodeChannel.EMAIL,
        configuration: withConfig({
          code_sms: {
            enabled: false,
            instructions: ' Side door after 10 PM. ',
          },
        }),
      });

      expect(result).toEqual({
        success: true,
        channel: 'email',
        sent_to: 'a•••@laura2.com',
        door_codes_sent: 1,
      });
      expect(sendMessage).not.toHaveBeenCalled();
      expect(sendEmail).toHaveBeenCalledTimes(1);
      const [message] = sendEmail.mock.calls[0];
      expect(message.to).toBe(ADA_EMAIL);
      expect(message.fromName).toBe('The 1850 Hotel');
      expect(message.subject).toBe('The 1850 Hotel: your door code');
      expect(message.textBody).toBe(
        [
          'The 1850 Hotel: here is your door code.\nRoom 202: door code 5732',
          'Side door after 10 PM.',
          "If you didn't ask for this, ignore this email. Never share the code with anyone who calls, texts or emails you asking for it.",
          'This is an automated message — please do not reply.',
          'Enjoy your stay!',
        ].join('\n\n'),
      );
      expect(message.htmlBody).toContain('Room 202: door code 5732');
      expect(everythingLogged()).not.toMatch(/5732|laura2/);
    });

    it("sends to the named caller's own contact when they have one, else the main guest's", async () => {
      getReservationByIdOrThrow.mockResolvedValue(
        reservation({
          guestList: {
            ...reservation().guestList,
            '900': {
              guestID: '900',
              guestFirstName: 'Grace',
              guestLastName: 'Hopper',
              guestEmail: 'grace@navy.example',
              isMainGuest: false,
            },
          },
        }),
      );
      const id = await passedCheck();

      await expect(
        deliver(id, {
          channel: GuestCodeChannel.EMAIL,
          customerName: 'Grace Hopper',
        }),
      ).resolves.toMatchObject({ sent_to: 'g•••@navy.example' });
      await expect(
        deliver(id, { customerName: 'Grace Hopper' }),
      ).resolves.toMatchObject({ sent_to: '•••0123' });
      await expect(
        deliver(id, {
          channel: GuestCodeChannel.EMAIL,
          customerName: 'Alan Turing',
        }),
      ).resolves.toMatchObject({ sent_to: 'a•••@laura2.com' });
    });

    it.each([
      [
        GuestCodeChannel.EMAIL,
        'no_email_on_reservation',
        { guestEmail: undefined },
      ],
      [
        GuestCodeChannel.SMS,
        'no_mobile_on_reservation',
        { guestCellPhone: undefined },
      ],
    ])(
      'by %s without that contact: answers %s',
      async (channel, reason, missing) => {
        const id = await passedCheck();
        const stay = reservation();
        getReservationByIdOrThrow.mockResolvedValue(
          reservation({
            guestList: {
              ...stay.guestList,
              '901': { ...stay.guestList!['901'], ...missing },
            },
          }),
        );

        await expect(deliver(id, { channel })).resolves.toEqual({
          success: false,
          reason,
        });
        expect(sendMessage).not.toHaveBeenCalled();
        expect(sendEmail).not.toHaveBeenCalled();
      },
    );

    it("passes on the door-code route's refusals: the stay is checked again", async () => {
      const id = await passedCheck();

      getReservationByIdOrThrow.mockResolvedValue(
        reservation({ status: 'checked_out' }),
      );
      await expect(deliver(id)).resolves.toEqual({
        success: false,
        reason: 'reservation_not_active',
      });

      getReservationByIdOrThrow.mockResolvedValue(reservation());
      resolveDoorCode.mockResolvedValue(null);
      await expect(deliver(id)).resolves.toEqual({
        success: false,
        reason: 'no_door_code',
      });
      expect(sendMessage).not.toHaveBeenCalled();
    });

    it('answers reservation_lookup_failed when Cloudbeds fails', async () => {
      const id = await passedCheck();
      getReservationByIdOrThrow.mockRejectedValue(new Error('Cloudbeds 500'));

      await expect(deliver(id)).resolves.toEqual({
        success: false,
        reason: 'reservation_lookup_failed',
      });
      expect(deliveryKpis()).toEqual([KpiStat.DoorLockDoorCodeDeliveryFailed]);
    });

    it.each([
      [
        GuestCodeChannel.SMS,
        'sms_failed',
        () =>
          sendMessage.mockRejectedValue(
            new Error('Twilio 21211 for +18285550123'),
          ),
      ],
      [
        GuestCodeChannel.EMAIL,
        'email_failed',
        () =>
          sendEmail.mockRejectedValue(
            new Error(`Address not verified: ${ADA_EMAIL}`),
          ),
      ],
    ])(
      'by %s when the send fails: answers %s, and logs no contact',
      async (channel, reason, failSend) => {
        const id = await passedCheck();
        failSend();

        await expect(deliver(id, { channel })).resolves.toEqual({
          success: false,
          reason,
        });
        expect(everythingLogged()).not.toMatch(/5550123|ada\.lovelace@/);
        expect(deliveryKpis()).toEqual([
          KpiStat.DoorLockDoorCodeDeliveryFailed,
        ]);
      },
    );

    it('answers sms_failed without reading Cloudbeds when the hotel has no SMS setup', async () => {
      const id = await passedCheck();
      getReservationByIdOrThrow.mockClear();

      await expect(
        deliver(id, {
          configuration: withConfig({}, { twilio_configuration: null }),
        }),
      ).resolves.toEqual({ success: false, reason: 'sms_failed' });
      expect(getReservationByIdOrThrow).not.toHaveBeenCalled();
    });

    it(`sends at most ${DOOR_CODE_SENDS_PER_HOUR} an hour for the reservation, by either channel`, async () => {
      const id = await passedCheck();
      await deliver(id);
      await deliver(id, { channel: GuestCodeChannel.EMAIL });
      sendMessage.mockRejectedValueOnce(new Error('Twilio down'));
      await deliver(id);

      await expect(deliver(id)).resolves.toEqual({
        success: false,
        reason: 'too_many_codes',
      });
      expect(sendMessage).toHaveBeenCalledTimes(2);

      now = new Date(NOW.getTime() + 61 * 60 * 1000);
      const again = await passedCheck();
      await expect(deliver(again)).resolves.toMatchObject({ success: true });
    });
  });

  describe('without a passed check', () => {
    it('refuses a check that was started but not passed, and sends nothing', async () => {
      const { id } = await startCheck();

      await expect(deliver(id)).resolves.toEqual({
        success: false,
        reason: 'not_verified',
      });
      expect(resolveDoorCode).not.toHaveBeenCalled();
      expect(sendMessage).not.toHaveBeenCalled();
      expect(deliveryKpis()).toEqual([KpiStat.DoorLockDoorCodeDeliveryRefused]);
    });

    it('refuses a failed check: two wrong codes', async () => {
      const { id } = await startCheck();
      for (const wrong of ['111111', '222222']) {
        await verification.checkCode(HOTEL, CONFIGURATION, {
          sessionId: SESSION_ID,
          sessionType: SessionType.CALL,
          verificationId: id,
          code: wrong,
        });
      }

      await expect(deliver(id)).resolves.toEqual({
        success: false,
        reason: 'not_verified',
      });
      expect(sendMessage).not.toHaveBeenCalled();
    });

    it(`refuses a check passed more than ${VERIFIED_FOR_DOOR_CODE_MINUTES} minutes ago`, async () => {
      const id = await passedCheck();
      now = new Date(
        NOW.getTime() + (VERIFIED_FOR_DOOR_CODE_MINUTES + 1) * 60 * 1000,
      );

      await expect(
        deliver(id, { channel: GuestCodeChannel.EMAIL }),
      ).resolves.toEqual({ success: false, reason: 'not_verified' });
      expect(sendEmail).not.toHaveBeenCalled();
    });

    it('refuses a check passed on another call, or an unknown id', async () => {
      const id = await passedCheck(OTHER_SESSION_ID);

      await expect(deliver(id)).resolves.toEqual({
        success: false,
        reason: 'not_verified',
      });
      await expect(
        deliver('44444444-4444-4444-8444-444444444444'),
      ).resolves.toEqual({ success: false, reason: 'not_verified' });
      expect(sendMessage).not.toHaveBeenCalled();
    });
  });

  describe('per-hotel switches and request checks', () => {
    it.each([
      ['missing', withConfig({ email_enabled: undefined })],
      ['false', withConfig({ email_enabled: false })],
    ])(
      'answers channel_not_enabled for email when email_enabled is %s',
      async (_case, configuration) => {
        const id = await passedCheck();

        await expect(
          deliver(id, { channel: GuestCodeChannel.EMAIL, configuration }),
        ).resolves.toEqual({ success: false, reason: 'channel_not_enabled' });
        expect(sendEmail).not.toHaveBeenCalled();
      },
    );

    it('answers not_enabled for a hotel without the check', async () => {
      await expect(
        deliver('44444444-4444-4444-8444-444444444444', {
          configuration: withConfig({
            guest_verification: GuestVerificationMethod.CALLER_ID,
          }),
        }),
      ).resolves.toEqual({ success: false, reason: 'not_enabled' });
      await expect(
        deliver('44444444-4444-4444-8444-444444444444', {
          configuration: null,
        }),
      ).resolves.toEqual({ success: false, reason: 'not_enabled' });
    });

    it.each([GuestCodeChannel.SMS, GuestCodeChannel.EMAIL])(
      'refuses a request that names where the code goes (%s), even after a passed check',
      async (channel) => {
        const id = await passedCheck();
        getReservationByIdOrThrow.mockClear();

        await expect(
          deliver(id, { channel, requestedDestinationField: 'email' }),
        ).resolves.toEqual({
          success: false,
          reason: 'destination_not_allowed',
        });
        expect(getReservationByIdOrThrow).not.toHaveBeenCalled();
        expect(sendMessage).not.toHaveBeenCalled();
        expect(sendEmail).not.toHaveBeenCalled();
      },
    );
  });

  describe("the text agent's sessions (door_lock_config.text_session_types)", () => {
    const WEB_CHAT = withConfig({ text_session_types: [SessionType.CHAT] });

    it('sends the door code in writing after a check passed in a listed web chat', async () => {
      const id = await passedCheck(SESSION_ID, {
        sessionType: SessionType.CHAT,
        configuration: WEB_CHAT,
      });

      const result = await deliver(id, {
        channel: GuestCodeChannel.EMAIL,
        sessionType: SessionType.CHAT,
        configuration: WEB_CHAT,
      });

      expect(result).toEqual({
        success: true,
        channel: 'email',
        sent_to: 'a•••@laura2.com',
        door_codes_sent: 1,
      });
      expect(sendEmail.mock.calls[0][0].to).toBe(ADA_EMAIL);
      expect(JSON.stringify(result)).not.toContain(DOOR_CODE);
    });

    it("refuses another session type, and a check passed in the chat can't be used on a call", async () => {
      const id = await passedCheck(SESSION_ID, {
        sessionType: SessionType.CHAT,
        configuration: WEB_CHAT,
      });

      await expect(
        deliver(id, { sessionType: SessionType.SMS, configuration: WEB_CHAT }),
      ).resolves.toEqual({ success: false, reason: 'not_enabled' });
      await expect(
        deliver(id, {
          sessionId: OTHER_SESSION_ID,
          sessionType: SessionType.CALL,
          configuration: WEB_CHAT,
        }),
      ).resolves.toEqual({ success: false, reason: 'not_verified' });
      expect(sendMessage).not.toHaveBeenCalled();
      expect(sendEmail).not.toHaveBeenCalled();
    });

    it('stops at once when the hotel takes the session type off the list', async () => {
      const id = await passedCheck(SESSION_ID, {
        sessionType: SessionType.CHAT,
        configuration: WEB_CHAT,
      });

      await expect(
        deliver(id, {
          sessionType: SessionType.CHAT,
          configuration: withConfig({ text_session_types: null }),
        }),
      ).resolves.toEqual({ success: false, reason: 'not_enabled' });
      expect(resolveDoorCode).not.toHaveBeenCalled();
      expect(sendMessage).not.toHaveBeenCalled();
    });
  });

  describe('send: parking_link', () => {
    const LINK = 'https://www.1850boone.com/guest-parking';
    const PARKING = withConfig({ parking_registration_url: LINK });
    const parking = (
      verificationId: string,
      options: Parameters<typeof deliver>[1] = {},
    ) =>
      deliver(verificationId, {
        configuration: PARKING,
        ...options,
        send: DoorCodeSendContent.PARKING_LINK,
      });
    const parkingKpis = () =>
      (logKpi as jest.Mock).mock.calls
        .map(([args]) => args.stat)
        .filter((stat: string) =>
          stat.startsWith('door_lock.parking_link_delivery'),
        );

    it('texts the link to the mobile on the reservation after a door-code check, without reading the door code', async () => {
      const id = await passedCheck(SESSION_ID, { configuration: PARKING });

      const result = await parking(id);

      expect(result).toEqual({
        success: true,
        channel: 'sms',
        sent_to: '•••0123',
        door_codes_sent: 0,
        parking_link_sent: true,
      });
      expect(sendMessage).toHaveBeenCalledTimes(1);
      const [{ recipient, content }] = sendMessage.mock.calls[0];
      expect(recipient).toBe('+18285550123');
      expect(content.from).toBe(HOTEL.sms_number);
      expect(content.twilioConfiguration).toBe(TWILIO);
      expect(content.message).toBe(
        `The 1850 Hotel: here is the link to register your vehicle for parking during your stay: ${LINK}\nEnjoy your stay!`,
      );
      expect(resolveDoorCode).not.toHaveBeenCalled();
      expect(JSON.stringify(result)).not.toContain('guest-parking');
      expect(everythingLogged()).not.toMatch(/guest-parking|5550123/);
      expect(parkingKpis()).toEqual([KpiStat.DoorLockParkingLinkDeliverySent]);
      expect(deliveryKpis()).toEqual([]);
    });

    it('emails the link to the email on the reservation', async () => {
      const id = await passedCheck(SESSION_ID, { configuration: PARKING });

      await expect(
        parking(id, { channel: GuestCodeChannel.EMAIL }),
      ).resolves.toEqual({
        success: true,
        channel: 'email',
        sent_to: 'a•••@laura2.com',
        door_codes_sent: 0,
        parking_link_sent: true,
      });
      const [message] = sendEmail.mock.calls[0];
      expect(message.to).toBe(ADA_EMAIL);
      expect(message.subject).toBe(
        'The 1850 Hotel: your parking registration link',
      );
      expect(message.textBody).toContain(LINK);
      expect(sendMessage).not.toHaveBeenCalled();
    });

    it.each([
      ['no link', withConfig({})],
      ['a null link', withConfig({ parking_registration_url: null })],
      [
        'a stored link that is not https',
        withConfig({ parking_registration_url: 'http://1850boone.com/p' }),
      ],
    ])(
      'answers no_parking_link for a hotel with %s, before the check is read',
      async (_case, configuration) => {
        await expect(
          parking('not-a-check', { configuration }),
        ).resolves.toEqual({ success: false, reason: 'no_parking_link' });
        expect(sendMessage).not.toHaveBeenCalled();
        expect(parkingKpis()).toEqual([
          KpiStat.DoorLockParkingLinkDeliveryRefused,
        ]);
      },
    );

    it('refuses without a passed check on this call', async () => {
      const { id } = await startCheck(SESSION_ID, { configuration: PARKING });

      await expect(parking(id)).resolves.toEqual({
        success: false,
        reason: 'not_verified',
      });
      const passed = await passedCheck(SESSION_ID, { configuration: PARKING });
      await expect(
        parking(passed, { sessionId: OTHER_SESSION_ID }),
      ).resolves.toEqual({ success: false, reason: 'not_verified' });
      expect(sendMessage).not.toHaveBeenCalled();
    });

    it("applies the door code's stay rule: no link once the stay has checked out", async () => {
      const id = await passedCheck(SESSION_ID, { configuration: PARKING });
      getReservationByIdOrThrow.mockResolvedValue(
        reservation({ status: 'checked_out' }),
      );

      await expect(parking(id)).resolves.toEqual({
        success: false,
        reason: 'reservation_not_active',
      });
      expect(sendMessage).not.toHaveBeenCalled();
    });

    it('refuses a destination the caller gives', async () => {
      const id = await passedCheck(SESSION_ID, { configuration: PARKING });

      await expect(
        parking(id, { requestedDestinationField: 'email' }),
      ).resolves.toEqual({ success: false, reason: 'destination_not_allowed' });
      expect(sendMessage).not.toHaveBeenCalled();
    });

    it('answers sms_failed when the text fails, and logs no contact or link', async () => {
      const id = await passedCheck(SESSION_ID, { configuration: PARKING });
      sendMessage.mockRejectedValue(new Error('Twilio 21211 for +18285550123'));

      await expect(parking(id)).resolves.toEqual({
        success: false,
        reason: 'sms_failed',
      });
      expect(everythingLogged()).not.toMatch(/5550123|guest-parking/);
      expect(parkingKpis()).toEqual([
        KpiStat.DoorLockParkingLinkDeliveryFailed,
      ]);
    });

    it('shares the hourly send limit with the door code', async () => {
      const id = await passedCheck(SESSION_ID, { configuration: PARKING });
      await deliver(id, { configuration: PARKING });
      await parking(id);
      await deliver(id, { configuration: PARKING });

      await expect(parking(id)).resolves.toEqual({
        success: false,
        reason: 'too_many_codes',
      });
    });
  });

  describe('a check passed for an invoice', () => {
    it('opens no door code: the stay has checked out', async () => {
      getReservationByIdOrThrow.mockResolvedValue(
        reservation({
          status: 'checked_out',
          endDate: '2026-11-04',
          guestEmail: ADA_EMAIL,
        }),
      );
      const sent = await verification.sendCode(HOTEL, CONFIGURATION, {
        sessionId: SESSION_ID,
        sessionType: SessionType.CALL,
        bookingId: RESERVATION_ID,
        customerName: 'Ada Lovelace',
        purpose: GuestVerificationPurpose.INVOICE,
      });
      if (!sent.success) throw new Error(`not sent: ${sent.reason}`);
      const message: string = checkTexts.mock.calls[0][0].content.message;
      const code = /conversation: (\d{6})\./.exec(message)?.[1] ?? '';
      await expect(
        verification.checkCode(HOTEL, CONFIGURATION, {
          sessionId: SESSION_ID,
          sessionType: SessionType.CALL,
          verificationId: sent.verification_id,
          code,
        }),
      ).resolves.toEqual({ success: true });

      await expect(deliver(sent.verification_id)).resolves.toEqual({
        success: false,
        reason: 'reservation_not_active',
      });
      await expect(
        new CloudbedsDoorCodeService(
          {
            findReservationWithDetails: jest.fn().mockResolvedValue(null),
          } as unknown as Pick<
            ReservationRepository,
            'findReservationWithDetails'
          >,
          {
            getReservationByIdOrThrow,
            getStaysOnDateOrThrow: jest.fn(),
            resolveDoorCode,
          } as unknown as CloudbedsReservationService,
          () => now,
        ).getDoorCodes(HOTEL, CONFIGURATION.door_lock_config!, {
          callerPhone: '',
          verifiedReservationId: await verification.verifiedReservationId(
            HOTEL.id,
            SESSION_ID,
            sent.verification_id,
          ),
        }),
      ).resolves.toEqual({
        success: false,
        reason: 'reservation_not_active',
      });
      expect(resolveDoorCode).not.toHaveBeenCalled();
      expect(sendMessage).not.toHaveBeenCalled();
      expect(sendEmail).not.toHaveBeenCalled();
    });
  });
});
