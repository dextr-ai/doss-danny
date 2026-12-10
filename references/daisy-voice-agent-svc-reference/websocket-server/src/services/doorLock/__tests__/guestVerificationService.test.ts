/* global beforeEach, describe, expect, it, jest */
import { CloudbedsReservationService } from '@/cloudbeds/services/reservationService';
import { CloudbedsGetReservationResponseData } from '@/cloudbeds/types';
import { GuestCodeChannel } from '@/dtos/enum/GuestCodeChannel';
import { GuestVerificationPurpose } from '@/dtos/enum/GuestVerificationPurpose';
import { SessionType } from '@/dtos/enum/SessionType';
import { Hotel } from '@/models/Hotel';
import { HotelConfiguration } from '@/models/HotelConfiguration';
import { GuestVerificationRepository } from '@/repositories/GuestVerificationRepository';
import { ReservationRepository } from '@/repositories/ReservationRepository';
import {
  GuestVerificationFailureReason,
  GuestVerificationService,
  VERIFICATION_CODE_VALID_MINUTES,
  VERIFICATION_FAILED_LOCK_MINUTES,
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
  },
  twilio_configuration: TWILIO,
  sms_agent_enabled: true,
} as unknown as HotelConfiguration;
const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_SESSION_ID = '33333333-3333-4333-8333-333333333333';
const RESERVATION_ID = '6098484913491';
/** 8 PM on Nov 4 in Boone: already Nov 5 in UTC. */
const NOW = new Date('2026-11-04T20:00:00-05:00');

/** Ada Lovelace (the main guest, mobile stored without +1), Nov 3 to 6, with Grace Hopper (no phone). */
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
        isMainGuest: true,
      },
    },
    ...overrides,
  };
}

describe('GuestVerificationService', () => {
  const ctx = installPgMemTestContextWithoutHotel();
  let now: Date;
  let secret: string;
  let getReservationByIdOrThrow: jest.Mock;
  let findReservationWithDetails: jest.Mock;
  let sendMessage: jest.Mock;
  let sendEmail: jest.Mock;
  let service: GuestVerificationService;

  beforeEach(() => {
    jest.clearAllMocks();
    now = NOW;
    secret = 'test-secret';
    getReservationByIdOrThrow = jest.fn().mockResolvedValue(reservation());
    findReservationWithDetails = jest.fn().mockResolvedValue(null);
    sendMessage = jest.fn().mockResolvedValue('SM123');
    sendEmail = jest.fn().mockResolvedValue('ses-message-id');
    service = new GuestVerificationService(
      new GuestVerificationRepository(ctx.knex),
      {
        findReservationWithDetails,
      } as unknown as Pick<ReservationRepository, 'findReservationWithDetails'>,
      { getReservationByIdOrThrow } as unknown as Pick<
        CloudbedsReservationService,
        'getReservationByIdOrThrow'
      >,
      { sendMessage } as unknown as Pick<SMSNotificationService, 'sendMessage'>,
      () => now,
      () => secret,
      { sendEmail } as unknown as Pick<EmailService, 'sendEmail'>,
    );
  });

  function send(
    customerName = 'Ada Lovelace',
    {
      bookingId = RESERVATION_ID,
      sessionId = SESSION_ID,
      sessionType = SessionType.CALL,
      configuration = CONFIGURATION,
      channel,
      purpose,
      requestedDestinationField,
    }: {
      bookingId?: string;
      sessionId?: string;
      sessionType?: string;
      configuration?: HotelConfiguration | null;
      channel?: GuestCodeChannel;
      purpose?: GuestVerificationPurpose;
      requestedDestinationField?: string;
    } = {},
  ) {
    return service.sendCode(HOTEL, configuration, {
      sessionId,
      sessionType,
      bookingId,
      customerName,
      channel,
      purpose,
      requestedDestinationField,
    });
  }

  function textedCode(call = 0): string {
    const message: string = sendMessage.mock.calls[call][0].content.message;
    return /conversation: (\d{6})\./.exec(message)?.[1] ?? '';
  }

  function check(
    verificationId: string,
    code: string,
    sessionId = SESSION_ID,
    {
      sessionType = SessionType.CALL,
      configuration = CONFIGURATION,
    }: { sessionType?: string; configuration?: HotelConfiguration | null } = {},
  ) {
    return service.checkCode(HOTEL, configuration, {
      sessionId,
      sessionType,
      verificationId,
      code,
    });
  }

  /** A 6-digit code that none of the texts so far carried. */
  function wrongCode(): string {
    const texted = sendMessage.mock.calls.map((_call, index) =>
      textedCode(index),
    );
    return ['111111', '222222', '333333'].find(
      (code) => !texted.includes(code),
    ) as string;
  }

  function kpiStats(): string[] {
    return (logKpi as jest.Mock).mock.calls.map(([args]) => args.stat);
  }

  async function sentId(): Promise<string> {
    const result = await send();
    if (!result.success) throw new Error(`not sent: ${result.reason}`);
    return result.verification_id;
  }

  describe('sendCode', () => {
    it("texts a 6-digit code to the guest's mobile on the reservation and returns only an id", async () => {
      const result = await send();

      expect(result).toEqual({
        success: true,
        verification_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        expires_in_minutes: VERIFICATION_CODE_VALID_MINUTES,
        replaces_earlier_code: false,
        channel: 'sms',
      });
      expect(sendMessage).toHaveBeenCalledTimes(1);
      const [{ recipient, content }] = sendMessage.mock.calls[0];
      expect(recipient).toBe('+18285550123');
      expect(content.from).toBe(HOTEL.sms_number);
      expect(content.twilioConfiguration).toBe(TWILIO);
      expect(content.message).toMatch(
        /^The 1850 Hotel: someone contacting us asked for your room's door code\. If that's you or someone in your party, give us this code in that conversation: [1-9]\d{5}\. /,
      );
      expect(content.message).toContain(
        'Never give it to anyone who calls or texts you asking for it.',
      );
      const answer = JSON.stringify(result);
      expect(answer).not.toContain('8285550123');
      expect(answer).not.toContain('Ada');
      expect(kpiStats()).toEqual([KpiStat.DoorLockGuestVerificationSent]);
    });

    it('stores only a hash of the code, tied to the call and the reservation', async () => {
      const id = await sentId();
      const rows = await ctx.knex('guest_verifications').select('*');

      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        id,
        hotel_id: HOTEL.id,
        session_id: SESSION_ID,
        reservation_id: RESERVATION_ID,
        attempts: 0,
        verified_at: null,
      });
      expect(rows[0].code_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(rows[0])).not.toContain(textedCode());
    });

    it("texts the main guest's mobile when the caller is a guest without a phone", async () => {
      await expect(send('Grace Hopper')).resolves.toMatchObject({
        success: true,
      });
      expect(sendMessage.mock.calls[0][0].recipient).toBe('+18285550123');
    });

    it("prefers the caller's own number on the reservation", async () => {
      getReservationByIdOrThrow.mockResolvedValue(
        reservation({
          guestList: {
            ...reservation().guestList,
            '900': {
              guestID: '900',
              guestFirstName: 'Grace',
              guestLastName: 'Hopper',
              guestPhone: '+1 (828) 555-0999',
              isMainGuest: false,
            },
          },
        }),
      );

      await send('Grace Hopper');

      expect(sendMessage.mock.calls[0][0].recipient).toBe('+18285550999');
    });

    it('accepts a name speech-to-text heard a letter off', async () => {
      await expect(send('Ada Lovelase')).resolves.toMatchObject({
        success: true,
      });
    });

    it('accepts a last name heard with a syllable dropped', async () => {
      await expect(send('Ada Velace')).resolves.toMatchObject({
        success: true,
      });
    });

    it('finds a Daisy BK booking through its Cloudbeds id', async () => {
      findReservationWithDetails.mockResolvedValue({
        external_id: RESERVATION_ID,
      });

      await expect(
        send('Ada Lovelace', { bookingId: 'BK12345' }),
      ).resolves.toMatchObject({ success: true });
      expect(findReservationWithDetails).toHaveBeenCalledWith(
        'BK12345',
        HOTEL.id,
      );
      expect(getReservationByIdOrThrow).toHaveBeenCalledWith(
        HOTEL,
        RESERVATION_ID,
      );
    });

    it.each([
      ['a last name alone', 'Lovelace'],
      ['someone else', 'Alan Turing'],
    ])('refuses %s, and texts nothing', async (_label, name) => {
      await expect(send(name)).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.GUEST_NOT_ON_RESERVATION,
      });
      expect(sendMessage).not.toHaveBeenCalled();
      expect(await ctx.knex('guest_verifications').count('* as n')).toEqual([
        { n: 0 },
      ]);
      expect(kpiStats()).toEqual([KpiStat.DoorLockGuestVerificationRefused]);
    });

    it('checks the name before the stay, so a stranger learns nothing about it', async () => {
      getReservationByIdOrThrow.mockResolvedValue(
        reservation({ status: 'canceled' }),
      );

      await expect(send('Alan Turing')).resolves.toMatchObject({
        reason: GuestVerificationFailureReason.GUEST_NOT_ON_RESERVATION,
      });
      await expect(send('Ada Lovelace')).resolves.toMatchObject({
        reason: GuestVerificationFailureReason.RESERVATION_NOT_ACTIVE,
      });
    });

    it.each([
      ['checked out', { status: 'checked_out' }],
      ['a no-show', { status: 'no_show' }],
    ])('refuses a stay that is %s', async (_label, overrides) => {
      getReservationByIdOrThrow.mockResolvedValue(reservation(overrides));

      await expect(send()).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.RESERVATION_NOT_ACTIVE,
      });
      expect(sendMessage).not.toHaveBeenCalled();
    });

    it("refuses a stay that doesn't cover today in the hotel's timezone", async () => {
      getReservationByIdOrThrow.mockResolvedValue(
        reservation({ startDate: '2026-11-05', endDate: '2026-11-07' }),
      );

      await expect(send()).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.NOT_IN_STAY_WINDOW,
      });
    });

    it.each([
      ['no phone at all', undefined],
      ["only the hotel's own number", '(828) 830-1850'],
      ['a number too short to text', '555-0123'],
      ['a number from another country', '+44 7700 900123'],
    ])('refuses when the reservation has %s', async (_label, phone) => {
      getReservationByIdOrThrow.mockResolvedValue(
        reservation({
          guestList: {
            '901': {
              guestID: '901',
              guestFirstName: 'Ada',
              guestLastName: 'Lovelace',
              guestCellPhone: phone,
              isMainGuest: true,
            },
          },
        }),
      );

      await expect(send()).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.NO_MOBILE_ON_RESERVATION,
      });
      expect(sendMessage).not.toHaveBeenCalled();
    });

    it.each([
      ['no configuration', null],
      [
        'the caller ID check',
        {
          ...CONFIGURATION,
          door_lock_config: {
            ...CONFIGURATION.door_lock_config,
            guest_verification: GuestVerificationMethod.CALLER_ID,
          },
        },
      ],
      [
        'door codes that are not read from Cloudbeds',
        {
          ...CONFIGURATION,
          door_lock_config: {
            ...CONFIGURATION.door_lock_config,
            source_of_truth: DoorLockSourceOfTruth.ALFRED,
          },
        },
      ],
    ])('does nothing for a hotel with %s', async (_label, configuration) => {
      await expect(
        send('Ada Lovelace', {
          configuration: configuration as HotelConfiguration | null,
        }),
      ).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.NOT_ENABLED,
      });
      expect(getReservationByIdOrThrow).not.toHaveBeenCalled();
    });

    it.each([
      ['Cloudbeds has no such reservation', null],
      ["it is another property's", reservation({ propertyID: '999999' })],
    ])('answers reservation_not_found when %s', async (_label, found) => {
      getReservationByIdOrThrow.mockResolvedValue(found);

      await expect(send()).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.RESERVATION_NOT_FOUND,
      });
    });

    it('answers reservation_lookup_failed when Cloudbeds fails', async () => {
      getReservationByIdOrThrow.mockRejectedValue(new Error('Cloudbeds 500'));

      await expect(send()).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.RESERVATION_LOOKUP_FAILED,
      });
      expect(kpiStats()).toEqual([KpiStat.DoorLockGuestVerificationFailed]);
    });

    it('sends at most 3 codes an hour for a reservation, across calls', async () => {
      for (const sessionId of [SESSION_ID, OTHER_SESSION_ID, SESSION_ID]) {
        await expect(
          send('Ada Lovelace', { sessionId }),
        ).resolves.toMatchObject({
          success: true,
        });
      }
      await expect(
        send('Ada Lovelace', {
          sessionId: '44444444-4444-4444-8444-444444444444',
        }),
      ).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.TOO_MANY_CODES,
      });
      expect(sendMessage).toHaveBeenCalledTimes(3);

      now = new Date(NOW.getTime() + 61 * 60 * 1000);
      await expect(send()).resolves.toMatchObject({ success: true });
    });

    it('sends at most 3 codes an hour on one call, whatever the reservation', async () => {
      for (const id of ['1', '2', '3']) {
        getReservationByIdOrThrow.mockResolvedValueOnce(
          reservation({ reservationID: `700000000000${id}` }),
        );
        await expect(send()).resolves.toMatchObject({ success: true });
      }

      await expect(send()).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.TOO_MANY_CODES,
      });
      expect(getReservationByIdOrThrow).toHaveBeenCalledTimes(3);
    });

    it('answers sms_failed, and the code never works, when Twilio refuses the text', async () => {
      sendMessage.mockRejectedValue(new Error('Twilio 21211 for +18285550123'));

      const result = await send();

      expect(result).toEqual({
        success: false,
        reason: GuestVerificationFailureReason.SMS_FAILED,
      });
      const [row] = await ctx.knex('guest_verifications').select('*');
      await expect(check(row.id, textedCode())).resolves.toMatchObject({
        success: false,
        reason: GuestVerificationFailureReason.EXPIRED,
      });
      expect(kpiStats()).toContain(KpiStat.DoorLockGuestVerificationFailed);
    });

    it('answers sms_failed without a code when the hotel has no SMS setup', async () => {
      await expect(
        send('Ada Lovelace', {
          configuration: {
            ...CONFIGURATION,
            twilio_configuration: null,
          } as HotelConfiguration,
        }),
      ).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.SMS_FAILED,
      });
      expect(sendMessage).not.toHaveBeenCalled();
      expect(await ctx.knex('guest_verifications').count('* as n')).toEqual([
        { n: 0 },
      ]);
    });

    it('sends nothing without ENCRYPTION_SECRET', async () => {
      secret = '';

      await expect(send()).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.UNAVAILABLE,
      });
      expect(getReservationByIdOrThrow).not.toHaveBeenCalled();
    });
  });

  describe('checkCode', () => {
    it('passes the right code once, and the door-code route then gets the reservation', async () => {
      const id = await sentId();
      expect(
        await service.verifiedReservationId(HOTEL.id, SESSION_ID, id),
      ).toBeNull();

      await expect(check(id, textedCode())).resolves.toEqual({ success: true });

      expect(
        await service.verifiedReservationId(HOTEL.id, SESSION_ID, id),
      ).toBe(RESERVATION_ID);
      await expect(check(id, '000000')).resolves.toEqual({ success: true });
      expect(kpiStats()).toEqual([
        KpiStat.DoorLockGuestVerificationSent,
        KpiStat.DoorLockGuestVerificationPassed,
      ]);
    });

    it('reads the code the way a caller says it, with spaces or dashes', async () => {
      const id = await sentId();
      const code = textedCode();

      await expect(
        check(id, `${code.slice(0, 3)} - ${code.slice(3)}`),
      ).resolves.toEqual({ success: true });
    });

    it('allows two tries: one wrong code leaves one, two wrong codes end the check', async () => {
      const id = await sentId();
      await expect(check(id, wrongCode())).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.WRONG_CODE,
        attempts_left: 1,
      });
      await expect(check(id, wrongCode())).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.TOO_MANY_ATTEMPTS,
      });
      await expect(check(id, textedCode())).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.TOO_MANY_ATTEMPTS,
      });
      expect(
        await service.verifiedReservationId(HOTEL.id, SESSION_ID, id),
      ).toBeNull();
    });

    it(`expires the code after ${VERIFICATION_CODE_VALID_MINUTES} minutes`, async () => {
      const id = await sentId();
      now = new Date(
        NOW.getTime() + VERIFICATION_CODE_VALID_MINUTES * 60 * 1000,
      );

      await expect(check(id, textedCode())).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.EXPIRED,
      });
    });

    it('only works on the call that sent it, at the hotel that sent it', async () => {
      const id = await sentId();

      await expect(check(id, textedCode(), OTHER_SESSION_ID)).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.VERIFICATION_NOT_FOUND,
      });
      await expect(
        service.checkCode(
          { ...HOTEL, id: '55555555-5555-4555-8555-555555555555' } as Hotel,
          CONFIGURATION,
          {
            sessionId: SESSION_ID,
            sessionType: SessionType.CALL,
            verificationId: id,
            code: textedCode(),
          },
        ),
      ).resolves.toMatchObject({
        reason: GuestVerificationFailureReason.VERIFICATION_NOT_FOUND,
      });
      await expect(check('not-a-uuid', '123456')).resolves.toMatchObject({
        reason: GuestVerificationFailureReason.VERIFICATION_NOT_FOUND,
      });
      // None of those counted as a try.
      await expect(check(id, textedCode())).resolves.toEqual({ success: true });
    });
  });

  describe('verifiedReservationId', () => {
    it(`opens door codes for ${VERIFIED_FOR_DOOR_CODE_MINUTES} minutes, on that call only`, async () => {
      const id = await sentId();
      await check(id, textedCode());

      expect(
        await service.verifiedReservationId(HOTEL.id, OTHER_SESSION_ID, id),
      ).toBeNull();
      expect(
        await service.verifiedReservationId(HOTEL.id, undefined, id),
      ).toBeNull();
      expect(
        await service.verifiedReservationId(
          HOTEL.id,
          SESSION_ID,
          '44444444-4444-4444-8444-444444444444',
        ),
      ).toBeNull();

      now = new Date(
        NOW.getTime() + VERIFIED_FOR_DOOR_CODE_MINUTES * 60 * 1000,
      );
      expect(
        await service.verifiedReservationId(HOTEL.id, SESSION_ID, id),
      ).toBe(RESERVATION_ID);
      now = new Date(now.getTime() + 1000);
      expect(
        await service.verifiedReservationId(HOTEL.id, SESSION_ID, id),
      ).toBeNull();
    });
  });

  describe("Gather's rules on a real call", () => {
    it("doesn't use a try for a read-back that isn't 6 digits", async () => {
      const id = await sentId();

      await expect(check(id, '12345')).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.INCOMPLETE_CODE,
        attempts_left: 2,
      });
      await expect(check(id, 'four eight two')).resolves.toMatchObject({
        reason: GuestVerificationFailureReason.INCOMPLETE_CODE,
        attempts_left: 2,
      });
      await expect(check(id, wrongCode())).resolves.toMatchObject({
        reason: GuestVerificationFailureReason.WRONG_CODE,
        attempts_left: 1,
      });
      await expect(check(id, '1234567')).resolves.toMatchObject({
        reason: GuestVerificationFailureReason.INCOMPLETE_CODE,
        attempts_left: 1,
      });
      await expect(check(id, textedCode())).resolves.toEqual({ success: true });
    });

    it('sends no new code after two wrong codes: not on that call, and not for that booking on another call, for at least an hour after the failure', async () => {
      const id = await sentId();
      // The check fails 9 minutes after the code was sent.
      now = new Date(NOW.getTime() + 9 * 60 * 1000);
      await check(id, wrongCode());
      await check(id, wrongCode());

      await expect(send()).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.VERIFICATION_FAILED,
      });
      expect(getReservationByIdOrThrow).toHaveBeenCalledTimes(1);
      now = new Date(
        NOW.getTime() + (9 + VERIFICATION_FAILED_LOCK_MINUTES - 1) * 60 * 1000,
      );
      await expect(
        send('Ada Lovelace', { sessionId: OTHER_SESSION_ID }),
      ).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.VERIFICATION_FAILED,
      });
      expect(sendMessage).toHaveBeenCalledTimes(1);

      now = new Date(
        NOW.getTime() +
          (VERIFICATION_FAILED_LOCK_MINUTES +
            VERIFICATION_CODE_VALID_MINUTES +
            1) *
            60 *
            1000,
      );
      await expect(
        send('Ada Lovelace', { sessionId: OTHER_SESSION_ID }),
      ).resolves.toMatchObject({ success: true });
    });

    it('a new code on the call replaces the earlier one and keeps its count of wrong codes', async () => {
      const first = await sentId();
      await expect(check(first, wrongCode())).resolves.toMatchObject({
        reason: GuestVerificationFailureReason.WRONG_CODE,
        attempts_left: 1,
      });

      now = new Date(NOW.getTime() + 30 * 1000);
      const second = await send();
      expect(second).toMatchObject({
        success: true,
        replaces_earlier_code: true,
      });
      const secondId = (second as { verification_id: string }).verification_id;

      await expect(check(first, textedCode(0))).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.EXPIRED,
      });
      await expect(check(secondId, wrongCode())).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.TOO_MANY_ATTEMPTS,
      });
    });

    it('a failed text leaves the earlier code working', async () => {
      const first = await sentId();
      sendMessage.mockRejectedValueOnce(new Error('Twilio 30003'));

      await expect(send()).resolves.toMatchObject({
        reason: GuestVerificationFailureReason.SMS_FAILED,
      });
      await expect(check(first, textedCode(0))).resolves.toEqual({
        success: true,
      });
    });

    it("answers replaced_code, without using a try, when the guest reads out an earlier text's code", async () => {
      await sentId();
      now = new Date(NOW.getTime() + 30 * 1000);
      const second = await send();
      const secondId = (second as { verification_id: string }).verification_id;

      await expect(check(secondId, textedCode(0))).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.REPLACED_CODE,
        attempts_left: 2,
      });
      await expect(check(secondId, textedCode(1))).resolves.toEqual({
        success: true,
      });
    });

    it('needs the verification_id: the session is shared by every call from one caller number', async () => {
      const id = await sentId();
      await check(id, textedCode());

      await expect(check('', textedCode())).resolves.toMatchObject({
        reason: GuestVerificationFailureReason.VERIFICATION_NOT_FOUND,
      });
      expect(
        await service.verifiedReservationId(HOTEL.id, SESSION_ID, undefined),
      ).toBeNull();
      expect(
        await service.verifiedReservationId(HOTEL.id, SESSION_ID, id),
      ).toBe(RESERVATION_ID);
    });

    it('reads an id the agent copied in capitals, with spaces or without dashes', async () => {
      const id = await sentId();

      await expect(
        check(` ${id.toUpperCase().replace(/-/g, '')} `, textedCode()),
      ).resolves.toEqual({ success: true });
      expect(
        await service.verifiedReservationId(
          HOTEL.id,
          SESSION_ID,
          id.toUpperCase(),
        ),
      ).toBe(RESERVATION_ID);
    });

    it('retires the older open codes for the stay once a new one goes out, but never a newer one', async () => {
      const row = (id: string, createdAt: Date) => ({
        id,
        hotel_id: HOTEL.id,
        session_id: SESSION_ID,
        reservation_id: RESERVATION_ID,
        code_hash: 'b'.repeat(64),
        attempts: 0,
        expires_at: new Date(createdAt.getTime() + 10 * 60 * 1000),
        created_at: createdAt,
      });
      const older = '77777777-7777-4777-8777-777777777771';
      const newer = '77777777-7777-4777-8777-777777777772';
      // Codes that overlapping sends created just before and just after this one.
      await ctx
        .knex('guest_verifications')
        .insert([
          row(older, new Date(NOW.getTime() - 1000)),
          row(newer, new Date(NOW.getTime() + 1000)),
        ]);

      const sent = await send();

      const open = (
        await ctx
          .knex('guest_verifications')
          .where('expires_at', '>', NOW)
          .select('id')
      ).map((r: { id: string }) => r.id);
      expect(open.sort()).toEqual(
        [(sent as { verification_id: string }).verification_id, newer].sort(),
      );
    });

    it('answers withdrawn_code, without using a try, for the code of a later text whose send failed', async () => {
      const first = await sentId();
      now = new Date(NOW.getTime() + 30 * 1000);
      sendMessage.mockRejectedValueOnce(new Error('Twilio timed out'));
      await expect(send()).resolves.toMatchObject({
        reason: GuestVerificationFailureReason.SMS_FAILED,
      });

      await expect(check(first, textedCode(1))).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.WITHDRAWN_CODE,
        attempts_left: 2,
      });
      await expect(check(first, textedCode(0))).resolves.toEqual({
        success: true,
      });
    });

    it("does nothing for a hotel that hasn't switched the check on, without touching the table", async () => {
      const untouchable = new Proxy(
        {},
        { get: () => () => Promise.reject(new Error('table touched')) },
      );
      const offService = new GuestVerificationService(
        untouchable as never,
        { findReservationWithDetails } as never,
        { getReservationByIdOrThrow } as never,
        { sendMessage } as never,
        () => now,
        () => secret,
      );

      await expect(
        offService.checkCode(HOTEL, null, {
          sessionId: SESSION_ID,
          sessionType: SessionType.CALL,
          verificationId: '44444444-4444-4444-8444-444444444444',
          code: '123456',
        }),
      ).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.NOT_ENABLED,
      });
      await expect(
        offService.sendCode(HOTEL, null, {
          sessionId: SESSION_ID,
          sessionType: SessionType.CALL,
          bookingId: RESERVATION_ID,
          customerName: 'Ada Lovelace',
        }),
      ).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.NOT_ENABLED,
      });
    });

    it('keys the stored code with ENCRYPTION_SECRET', async () => {
      const id = await sentId();
      const otherSecret = new GuestVerificationService(
        new GuestVerificationRepository(ctx.knex),
        { findReservationWithDetails } as never,
        { getReservationByIdOrThrow } as never,
        { sendMessage } as never,
        () => now,
        () => 'another-secret',
      );

      await expect(
        otherSecret.checkCode(HOTEL, CONFIGURATION, {
          sessionId: SESSION_ID,
          sessionType: SessionType.CALL,
          verificationId: id,
          code: textedCode(),
        }),
      ).resolves.toMatchObject({
        reason: GuestVerificationFailureReason.WRONG_CODE,
      });
    });

    it('asks Cloudbeds about an id that only looks like a Daisy BK id', async () => {
      getReservationByIdOrThrow.mockResolvedValue(
        reservation({ reservationID: 'BKX7Q2M9TA' }),
      );

      await expect(
        send('Ada Lovelace', { bookingId: 'BKX7Q2M9TA' }),
      ).resolves.toMatchObject({ success: true });
      expect(findReservationWithDetails).toHaveBeenCalledWith(
        'BKX7Q2M9TA',
        HOTEL.id,
      );
      expect(getReservationByIdOrThrow).toHaveBeenCalledWith(
        HOTEL,
        'BKX7Q2M9TA',
      );
    });
  });
  describe('channel: email', () => {
    const EMAIL_CONFIGURATION = {
      ...CONFIGURATION,
      door_lock_config: {
        ...CONFIGURATION.door_lock_config,
        email_enabled: true,
      },
    } as HotelConfiguration;
    const ADA_EMAIL = 'ada.lovelace@laura2.com';

    function withEmails({
      main = ADA_EMAIL,
      grace,
      reservationLevel,
    }: {
      main?: string;
      grace?: string;
      reservationLevel?: string;
    } = {}): CloudbedsGetReservationResponseData {
      const base = reservation();
      return reservation({
        guestEmail: reservationLevel,
        guestList: {
          '900': { ...base.guestList!['900'], guestEmail: grace },
          '901': { ...base.guestList!['901'], guestEmail: main },
        },
      });
    }

    function sendByEmail(
      customerName = 'Ada Lovelace',
      configuration: HotelConfiguration | null = EMAIL_CONFIGURATION,
    ) {
      return send(customerName, {
        configuration,
        channel: GuestCodeChannel.EMAIL,
      });
    }

    function emailedCode(call = 0): string {
      const text: string = sendEmail.mock.calls[call][0].textBody;
      return /conversation:\n(\d{6})/.exec(text)?.[1] ?? '';
    }

    function everythingLogged(): string {
      return JSON.stringify([
        (logger.info as jest.Mock).mock.calls,
        (logger.warn as jest.Mock).mock.calls,
        (logger.error as jest.Mock).mock.calls,
      ]);
    }

    beforeEach(() => {
      getReservationByIdOrThrow.mockResolvedValue(withEmails());
    });

    it('emails the code to the guest email on the reservation, and that code passes the check', async () => {
      const result = await sendByEmail();

      expect(result).toEqual({
        success: true,
        verification_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        expires_in_minutes: VERIFICATION_CODE_VALID_MINUTES,
        replaces_earlier_code: false,
        channel: 'email',
      });
      expect(sendMessage).not.toHaveBeenCalled();
      expect(sendEmail).toHaveBeenCalledTimes(1);
      const [message] = sendEmail.mock.calls[0];
      expect(message.to).toBe(ADA_EMAIL);
      expect(message.fromName).toBe(HOTEL.name);
      expect(message.subject).toBe('The 1850 Hotel: your verification code');
      const code = emailedCode();
      expect(code).toMatch(/^[1-9]\d{5}$/);
      expect(message.textBody).toContain(
        "The 1850 Hotel: someone contacting us asked for your room's door code.",
      );
      expect(message.textBody).toContain('It expires in 10 minutes.');
      expect(message.textBody).toContain(
        "If not, ignore this email and don't share the code.",
      );
      expect(message.htmlBody).toContain(code);
      // The email service logs the subject.
      expect(message.subject).not.toContain(code);

      const answer = JSON.stringify(result);
      expect(answer).not.toContain('laura2');
      expect(answer).not.toContain(code);
      expect(everythingLogged()).not.toMatch(new RegExp(`laura2|${code}`));
      expect(kpiStats()).toEqual([KpiStat.DoorLockGuestVerificationSent]);

      if (!result.success) throw new Error('not sent');
      await expect(check(result.verification_id, code)).resolves.toEqual({
        success: true,
      });
      expect(
        await service.verifiedReservationId(
          HOTEL.id,
          SESSION_ID,
          result.verification_id,
        ),
      ).toBe(RESERVATION_ID);
    });

    it('needs no Twilio setup', async () => {
      await expect(
        sendByEmail('Ada Lovelace', {
          ...EMAIL_CONFIGURATION,
          twilio_configuration: null,
        } as HotelConfiguration),
      ).resolves.toMatchObject({ success: true, channel: 'email' });
    });

    it("prefers the caller's own email, then the main guest's, then the reservation's", async () => {
      getReservationByIdOrThrow.mockResolvedValue(
        withEmails({ grace: ' grace@navy.example ' }),
      );
      await sendByEmail('Grace Hopper');
      expect(sendEmail.mock.calls[0][0].to).toBe('grace@navy.example');

      getReservationByIdOrThrow.mockResolvedValue(withEmails());
      await sendByEmail('Grace Hopper');
      expect(sendEmail.mock.calls[1][0].to).toBe(ADA_EMAIL);

      getReservationByIdOrThrow.mockResolvedValue(
        withEmails({ main: '', reservationLevel: 'booker@example.org' }),
      );
      await sendByEmail('Grace Hopper');
      expect(sendEmail.mock.calls[2][0].to).toBe('booker@example.org');
    });

    it.each([
      ['no email', withEmails({ main: '' })],
      ['an email that is not an address', withEmails({ main: 'none' })],
    ])(
      'answers no_email_on_reservation for %s, and sends nothing',
      async (_case, stay) => {
        getReservationByIdOrThrow.mockResolvedValue(stay);

        await expect(sendByEmail()).resolves.toEqual({
          success: false,
          reason: GuestVerificationFailureReason.NO_EMAIL_ON_RESERVATION,
        });
        expect(sendEmail).not.toHaveBeenCalled();
        expect(sendMessage).not.toHaveBeenCalled();
        expect(await ctx.knex('guest_verifications').count('* as n')).toEqual([
          { n: 0 },
        ]);
      },
    );

    it('checks the name before looking for an email, so a stranger learns nothing', async () => {
      getReservationByIdOrThrow.mockResolvedValue(withEmails({ main: '' }));

      await expect(sendByEmail('Alan Turing')).resolves.toMatchObject({
        reason: GuestVerificationFailureReason.GUEST_NOT_ON_RESERVATION,
      });
    });

    it.each([
      ['missing', CONFIGURATION],
      [
        'false',
        {
          ...CONFIGURATION,
          door_lock_config: {
            ...CONFIGURATION.door_lock_config,
            email_enabled: false,
          },
        } as HotelConfiguration,
      ],
    ])(
      'answers channel_not_enabled when email_enabled is %s, before reading anything',
      async (_case, configuration) => {
        await expect(
          sendByEmail('Ada Lovelace', configuration),
        ).resolves.toEqual({
          success: false,
          reason: GuestVerificationFailureReason.CHANNEL_NOT_ENABLED,
        });
        expect(getReservationByIdOrThrow).not.toHaveBeenCalled();
        expect(sendEmail).not.toHaveBeenCalled();
        expect(kpiStats()).toEqual([KpiStat.DoorLockGuestVerificationRefused]);
      },
    );

    it('still answers not_enabled for a hotel without the check', async () => {
      await expect(sendByEmail('Ada Lovelace', null)).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.NOT_ENABLED,
      });
    });

    it.each([GuestCodeChannel.EMAIL, GuestCodeChannel.SMS])(
      'refuses a request that names where the code goes (%s), before reading anything',
      async (channel) => {
        await expect(
          send('Ada Lovelace', {
            configuration: EMAIL_CONFIGURATION,
            channel,
            requestedDestinationField: 'email',
          }),
        ).resolves.toEqual({
          success: false,
          reason: GuestVerificationFailureReason.DESTINATION_NOT_ALLOWED,
        });
        expect(getReservationByIdOrThrow).not.toHaveBeenCalled();
        expect(sendEmail).not.toHaveBeenCalled();
        expect(sendMessage).not.toHaveBeenCalled();
      },
    );

    it('answers email_failed, and the code never works, when SES refuses the email', async () => {
      sendEmail.mockRejectedValue(
        new Error(
          `Email address is not verified. The following identities failed the check: ${ADA_EMAIL}`,
        ),
      );

      await expect(sendByEmail()).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.EMAIL_FAILED,
      });
      const [row] = await ctx.knex('guest_verifications').select('*');
      await expect(check(row.id, emailedCode())).resolves.toMatchObject({
        success: false,
        reason: GuestVerificationFailureReason.EXPIRED,
      });
      expect(kpiStats()).toContain(KpiStat.DoorLockGuestVerificationFailed);
      expect(everythingLogged()).not.toContain('ada.lovelace@');
      expect(everythingLogged()).toContain('a•••@laura2.com');
    });

    it('follows the text rules: a new code by email replaces the texted one and keeps its count of wrong codes', async () => {
      const texted = await sentId();
      await expect(check(texted, wrongCode())).resolves.toMatchObject({
        reason: GuestVerificationFailureReason.WRONG_CODE,
        attempts_left: 1,
      });

      now = new Date(NOW.getTime() + 60 * 1000);
      const emailed = await sendByEmail();
      expect(emailed).toMatchObject({
        success: true,
        replaces_earlier_code: true,
      });
      if (!emailed.success) throw new Error('not sent');
      await expect(
        check(emailed.verification_id, textedCode()),
      ).resolves.toMatchObject({
        reason: GuestVerificationFailureReason.REPLACED_CODE,
      });
      await expect(check(texted, textedCode())).resolves.toMatchObject({
        reason: GuestVerificationFailureReason.EXPIRED,
      });
      await expect(
        check(emailed.verification_id, '999999'),
      ).resolves.toMatchObject({
        reason: GuestVerificationFailureReason.TOO_MANY_ATTEMPTS,
      });
    });

    it('counts emailed and texted codes together: 3 an hour', async () => {
      await sentId();
      await sendByEmail();
      await sendByEmail();

      await expect(sendByEmail()).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.TOO_MANY_CODES,
      });
      expect(sendEmail).toHaveBeenCalledTimes(2);
    });

    it(`expires the emailed code after ${VERIFICATION_CODE_VALID_MINUTES} minutes`, async () => {
      const result = await sendByEmail();
      if (!result.success) throw new Error('not sent');
      now = new Date(
        NOW.getTime() + VERIFICATION_CODE_VALID_MINUTES * 60 * 1000,
      );

      await expect(
        check(result.verification_id, emailedCode()),
      ).resolves.toMatchObject({
        reason: GuestVerificationFailureReason.EXPIRED,
      });
    });
  });

  describe("the text agent's sessions (door_lock_config.text_session_types)", () => {
    function textConfiguration(
      textSessionTypes: unknown,
      extra: Record<string, unknown> = {},
    ): HotelConfiguration {
      return {
        ...CONFIGURATION,
        door_lock_config: {
          ...CONFIGURATION.door_lock_config,
          text_session_types: textSessionTypes,
          ...extra,
        },
      } as HotelConfiguration;
    }

    it.each([
      ['no list', undefined],
      ['null', null],
      ['an empty list', []],
      ['only other text sessions', ['CHAT', 'EMAIL']],
      ['a malformed list', 'SMS'],
    ])(
      'refuses an SMS conversation at a hotel with %s, before anything is read',
      async (_case, textSessionTypes) => {
        await expect(
          send('Ada Lovelace', {
            sessionType: SessionType.SMS,
            configuration: textConfiguration(textSessionTypes),
          }),
        ).resolves.toEqual({
          success: false,
          reason: GuestVerificationFailureReason.NOT_ENABLED,
        });
        expect(getReservationByIdOrThrow).not.toHaveBeenCalled();
        expect(sendMessage).not.toHaveBeenCalled();
        expect(logger.info).toHaveBeenCalledWith(
          expect.stringContaining('this kind of session'),
          expect.objectContaining({ sessionType: SessionType.SMS }),
        );
        expect(kpiStats()).toEqual([KpiStat.DoorLockGuestVerificationRefused]);
      },
    );

    it.each([SessionType.WEB, SessionType.EXTERNAL, '', 'call'])(
      'refuses a %p session even when a stored config lists it',
      async (sessionType) => {
        await expect(
          send('Ada Lovelace', {
            sessionType,
            configuration: textConfiguration([sessionType]),
          }),
        ).resolves.toMatchObject({
          reason: GuestVerificationFailureReason.NOT_ENABLED,
        });
        expect(sendMessage).not.toHaveBeenCalled();
      },
    );

    it.each([SessionType.SMS, SessionType.CHAT, SessionType.EMAIL])(
      'runs the whole check in a listed %s conversation: the guest types the code back',
      async (sessionType) => {
        const configuration = textConfiguration([sessionType]);
        const sent = await send('Ada Lovelace', { sessionType, configuration });
        if (!sent.success) throw new Error(`not sent: ${sent.reason}`);

        expect(sendMessage).toHaveBeenCalledTimes(1);
        expect(sendMessage.mock.calls[0][0].recipient).toBe('+18285550123');
        await expect(
          check(sent.verification_id, ` ${textedCode()} `, SESSION_ID, {
            sessionType,
            configuration,
          }),
        ).resolves.toEqual({ success: true });
      },
    );

    it("emails the code in a listed web chat when the hotel emails codes, to the reservation's email only", async () => {
      getReservationByIdOrThrow.mockResolvedValue(
        reservation({ guestEmail: 'ada.lovelace@laura2.com' }),
      );

      const sent = await send('Ada Lovelace', {
        sessionType: SessionType.CHAT,
        configuration: textConfiguration([SessionType.CHAT], {
          email_enabled: true,
        }),
        channel: GuestCodeChannel.EMAIL,
      });

      expect(sent).toMatchObject({ success: true, channel: 'email' });
      expect(sendEmail).toHaveBeenCalledTimes(1);
      expect(sendEmail.mock.calls[0][0].to).toBe('ada.lovelace@laura2.com');
      expect(sendMessage).not.toHaveBeenCalled();
    });

    it('still refuses an address the conversation names', async () => {
      await expect(
        send('Ada Lovelace', {
          sessionType: SessionType.CHAT,
          configuration: textConfiguration([SessionType.CHAT]),
          requestedDestinationField: 'email',
        }),
      ).resolves.toMatchObject({
        reason: GuestVerificationFailureReason.DESTINATION_NOT_ALLOWED,
      });
      expect(getReservationByIdOrThrow).not.toHaveBeenCalled();
    });

    it('stops a check in progress once the hotel takes the session type off the list', async () => {
      const sent = await send('Ada Lovelace', {
        sessionType: SessionType.SMS,
        configuration: textConfiguration([SessionType.SMS]),
      });
      if (!sent.success) throw new Error(`not sent: ${sent.reason}`);

      await expect(
        check(sent.verification_id, textedCode(), SESSION_ID, {
          sessionType: SessionType.SMS,
          configuration: textConfiguration([]),
        }),
      ).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.NOT_ENABLED,
      });
    });

    it('keeps calls working without any list', async () => {
      await expect(
        send('Ada Lovelace', { sessionType: SessionType.CALL }),
      ).resolves.toMatchObject({ success: true });
    });
  });

  describe('purpose: invoice', () => {
    const ADA_EMAIL = 'ada.lovelace@laura2.com';
    const invoice = { purpose: GuestVerificationPurpose.INVOICE };

    /** Checked out on Nov 3 (today is Nov 4 in Boone), the main guest's email on the reservation. */
    function checkedOut(
      overrides: Partial<CloudbedsGetReservationResponseData> = {},
    ): CloudbedsGetReservationResponseData {
      return reservation({
        status: 'checked_out',
        startDate: '2026-11-01',
        endDate: '2026-11-03',
        guestEmail: ADA_EMAIL,
        ...overrides,
      });
    }

    it('texts a code for a stay that checked out, saying it is for the invoice', async () => {
      getReservationByIdOrThrow.mockResolvedValue(checkedOut());

      const result = await send('Ada Lovelace', invoice);

      expect(result).toMatchObject({ success: true, channel: 'sms' });
      expect(sendMessage).toHaveBeenCalledTimes(1);
      const [{ recipient, content }] = sendMessage.mock.calls[0];
      expect(recipient).toBe('+18285550123');
      expect(content.message).toContain('asked for the invoice for your stay');
      expect(content.message).not.toContain('door code');
    });

    it('passes the check like any code, and the call then has that reservation', async () => {
      getReservationByIdOrThrow.mockResolvedValue(checkedOut());
      const sent = await send('Ada Lovelace', invoice);
      if (!sent.success) throw new Error(`not sent: ${sent.reason}`);

      await expect(check(sent.verification_id, textedCode())).resolves.toEqual({
        success: true,
      });
      await expect(
        service.verifiedReservationId(
          HOTEL.id,
          SESSION_ID,
          sent.verification_id,
        ),
      ).resolves.toBe(RESERVATION_ID);
    });

    it('allows a stay that checked out up to 365 days ago, not longer', async () => {
      getReservationByIdOrThrow.mockResolvedValue(
        checkedOut({ startDate: '2025-11-01', endDate: '2025-11-04' }),
      );
      await expect(send('Ada Lovelace', invoice)).resolves.toMatchObject({
        success: true,
      });

      getReservationByIdOrThrow.mockResolvedValue(
        checkedOut({ startDate: '2025-11-01', endDate: '2025-11-03' }),
      );
      await expect(
        send('Ada Lovelace', { ...invoice, sessionId: OTHER_SESSION_ID }),
      ).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.INVOICE_STAY_TOO_OLD,
      });
    });

    it.each([
      ['in house', { status: 'checked_in' }],
      [
        'still to come',
        { status: 'confirmed', startDate: '2026-12-01', endDate: '2026-12-03' },
      ],
      ['cancelled', { status: 'canceled' }],
      ['a no-show', { status: 'no_show' }],
    ])(
      'refuses a stay %s with not_checked_out, sending nothing',
      async (_case, overrides) => {
        getReservationByIdOrThrow.mockResolvedValue(checkedOut(overrides));

        await expect(send('Ada Lovelace', invoice)).resolves.toEqual({
          success: false,
          reason: GuestVerificationFailureReason.NOT_CHECKED_OUT,
        });
        expect(sendMessage).not.toHaveBeenCalled();
      },
    );

    it('refuses a stay without an email to send the invoice to, before texting a code', async () => {
      getReservationByIdOrThrow.mockResolvedValue(
        checkedOut({ guestEmail: '' }),
      );

      await expect(send('Ada Lovelace', invoice)).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.NO_EMAIL_ON_RESERVATION,
      });
      expect(sendMessage).not.toHaveBeenCalled();
    });

    it('checks the name before the stay, so a stranger learns nothing about it', async () => {
      getReservationByIdOrThrow.mockResolvedValue(
        checkedOut({ status: 'checked_in' }),
      );

      await expect(send('Mallory Jones', invoice)).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.GUEST_NOT_ON_RESERVATION,
      });
    });

    it('leaves the door-code check as it was: a checked-out stay gets no code for its door', async () => {
      getReservationByIdOrThrow.mockResolvedValue(checkedOut());

      await expect(send('Ada Lovelace')).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.RESERVATION_NOT_ACTIVE,
      });
      await expect(
        send('Ada Lovelace', { purpose: GuestVerificationPurpose.DOOR_CODE }),
      ).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.RESERVATION_NOT_ACTIVE,
      });
    });

    it('emails the code with the invoice wording when asked to', async () => {
      getReservationByIdOrThrow.mockResolvedValue(checkedOut());

      await expect(
        send('Ada Lovelace', {
          ...invoice,
          channel: GuestCodeChannel.EMAIL,
          configuration: {
            ...CONFIGURATION,
            door_lock_config: {
              ...CONFIGURATION.door_lock_config,
              email_enabled: true,
            },
          } as HotelConfiguration,
        }),
      ).resolves.toMatchObject({ success: true, channel: 'email' });
      expect(sendEmail.mock.calls[0][0].textBody).toContain(
        'asked for the invoice for your stay',
      );
    });
  });

  describe('purpose: verify', () => {
    const verify = { purpose: GuestVerificationPurpose.VERIFY };

    /** Booked for Dec 20 to 22; today is Nov 4 in Boone. */
    function upcoming(
      overrides: Partial<CloudbedsGetReservationResponseData> = {},
    ): CloudbedsGetReservationResponseData {
      return reservation({
        status: 'confirmed',
        startDate: '2026-12-20',
        endDate: '2026-12-22',
        ...overrides,
      });
    }

    async function sentVerify(
      overrides: Partial<CloudbedsGetReservationResponseData> = {},
    ): Promise<string> {
      getReservationByIdOrThrow.mockResolvedValue(upcoming(overrides));
      const sent = await send('Ada Lovelace', verify);
      if (!sent.success) throw new Error(`not sent: ${sent.reason}`);
      return sent.verification_id;
    }

    it("texts a code to the booking's mobile for a future booking, saying it is about the reservation", async () => {
      getReservationByIdOrThrow.mockResolvedValue(upcoming());

      await expect(send('Ada Lovelace', verify)).resolves.toMatchObject({
        success: true,
        channel: 'sms',
      });
      const [{ recipient, content }] = sendMessage.mock.calls[0];
      expect(recipient).toBe('+18285550123');
      expect(content.message).toContain('a change to your reservation');
      expect(content.message).not.toContain('door code');
    });

    it('passes the check with the right code, but opens no door code and no invoice', async () => {
      const id = await sentVerify();

      await expect(check(id, textedCode())).resolves.toEqual({ success: true });
      await expect(
        service.verifiedReservationId(HOTEL.id, SESSION_ID, id),
      ).resolves.toBeNull();
    });

    it('never opens a door code, even for a stay that is in house today', async () => {
      getReservationByIdOrThrow.mockResolvedValue(
        reservation({ status: 'checked_in' }),
      );
      const sent = await send('Ada Lovelace', verify);
      if (!sent.success) throw new Error(`not sent: ${sent.reason}`);
      await check(sent.verification_id, textedCode());

      await expect(
        service.verifiedReservationId(
          HOTEL.id,
          SESSION_ID,
          sent.verification_id,
        ),
      ).resolves.toBeNull();
    });

    it('still refuses the door-code purpose for the same upcoming booking', async () => {
      getReservationByIdOrThrow.mockResolvedValue(upcoming());

      await expect(send('Ada Lovelace')).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.NOT_IN_STAY_WINDOW,
      });
      expect(sendMessage).not.toHaveBeenCalled();
    });

    it('answers wrong_code with the tries left, and ends the check after two wrong codes', async () => {
      const id = await sentVerify();

      await expect(check(id, wrongCode())).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.WRONG_CODE,
        attempts_left: 1,
      });
      await expect(check(id, wrongCode())).resolves.toMatchObject({
        success: false,
        reason: GuestVerificationFailureReason.TOO_MANY_ATTEMPTS,
      });
      await expect(check(id, textedCode())).resolves.toMatchObject({
        success: false,
        reason: GuestVerificationFailureReason.TOO_MANY_ATTEMPTS,
      });
    });

    it(`expires the code after ${VERIFICATION_CODE_VALID_MINUTES} minutes`, async () => {
      const id = await sentVerify();
      now = new Date(
        NOW.getTime() + (VERIFICATION_CODE_VALID_MINUTES + 1) * 60 * 1000,
      );

      await expect(check(id, textedCode())).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.EXPIRED,
      });
    });

    it('only works on the call that sent it', async () => {
      const id = await sentVerify();

      await expect(
        check(id, textedCode(), OTHER_SESSION_ID),
      ).resolves.toMatchObject({
        success: false,
        reason: GuestVerificationFailureReason.VERIFICATION_NOT_FOUND,
      });
    });

    it('keeps the rate limit: 3 codes an hour for a reservation', async () => {
      getReservationByIdOrThrow.mockResolvedValue(upcoming());
      for (const sessionId of [
        SESSION_ID,
        OTHER_SESSION_ID,
        '44444444-4444-4444-8444-444444444444',
      ]) {
        await expect(
          send('Ada Lovelace', { ...verify, sessionId }),
        ).resolves.toMatchObject({ success: true });
      }

      await expect(
        send('Ada Lovelace', {
          ...verify,
          sessionId: '55555555-5555-4555-8555-555555555555',
        }),
      ).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.TOO_MANY_CODES,
      });
    });

    it('checks the name before the stay, so a stranger learns nothing about it', async () => {
      getReservationByIdOrThrow.mockResolvedValue(upcoming());

      await expect(send('Mallory Jones', verify)).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.GUEST_NOT_ON_RESERVATION,
      });
    });

    it('refuses a booking that already checked out, sending nothing', async () => {
      getReservationByIdOrThrow.mockResolvedValue(
        upcoming({
          status: 'checked_out',
          startDate: '2026-11-01',
          endDate: '2026-11-03',
        }),
      );

      await expect(send('Ada Lovelace', verify)).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.RESERVATION_NOT_ACTIVE,
      });
      expect(sendMessage).not.toHaveBeenCalled();
    });

    it('refuses a past booking that was never checked out', async () => {
      getReservationByIdOrThrow.mockResolvedValue(
        upcoming({ startDate: '2026-11-01', endDate: '2026-11-03' }),
      );

      await expect(send('Ada Lovelace', verify)).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.NOT_IN_STAY_WINDOW,
      });
    });

    it.each([
      ['cancelled', 'canceled'],
      ['a no-show', 'no_show'],
      ['not confirmed', 'not_confirmed'],
    ])('refuses a booking %s', async (_case, status) => {
      getReservationByIdOrThrow.mockResolvedValue(upcoming({ status }));

      await expect(send('Ada Lovelace', verify)).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.RESERVATION_NOT_ACTIVE,
      });
      expect(sendMessage).not.toHaveBeenCalled();
    });

    it('allows a booking that checks out today', async () => {
      getReservationByIdOrThrow.mockResolvedValue(
        upcoming({ startDate: '2026-11-02', endDate: '2026-11-04' }),
      );

      await expect(send('Ada Lovelace', verify)).resolves.toMatchObject({
        success: true,
      });
    });

    it('never sends to a number the request names', async () => {
      getReservationByIdOrThrow.mockResolvedValue(upcoming());

      await expect(
        send('Ada Lovelace', { ...verify, requestedDestinationField: 'phone' }),
      ).resolves.toEqual({
        success: false,
        reason: GuestVerificationFailureReason.DESTINATION_NOT_ALLOWED,
      });
      expect(sendMessage).not.toHaveBeenCalled();
    });
  });
});
