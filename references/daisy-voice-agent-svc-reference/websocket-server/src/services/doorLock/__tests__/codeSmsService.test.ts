/* global afterEach, beforeEach, describe, expect, it, jest, setTimeout */
import { TwilioError } from '@/errors/TwilioError';
import { Hotel } from '@/models/Hotel';
import {
  CODE_SMS_TIMEOUT_MS,
  CodeSmsService,
  textableGuestNumber,
} from '@/services/doorLock/codeSmsService';
import { HotelService } from '@/services/hotel/hotelService';
import { HotelConfigurationService } from '@/services/hotelConfiguration/hotelConfigurationService';
import { CodeSmsLine } from '@/services/messaging/messageTemplates';
import { SMSNotificationService } from '@/services/notification/smsNotificationService';
import { Country } from '@/types/enums';
import { DoorLockConfig } from '@/types/hotelConfiguration';
import { KpiStat, logKpi } from '@/utils/kpiLogger';
import logger from '@/utils/logger';

jest.mock('@/utils/kpiLogger', () => {
  const actual = jest.requireActual('@/utils/kpiLogger');
  return { ...actual, logKpi: jest.fn() };
});

jest.mock('@/utils/logger', () => ({
  __esModule: true,
  default: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.mock('@/config', () => {
  const actual = jest.requireActual('@/config').default;
  return {
    __esModule: true,
    default: { ...actual, DEFAULT_SMS_NUMBER: '+15559990000' },
  };
});

const HOTEL_ID = 'hotel-1';
/** The session's caller number, as validatePhoneNumber stores it: digits only. */
const CALLER = '15552223333';
const TWILIO = { twilioAccountSid: 'AC123', twilioAuthToken: 'token' };
const INSTRUCTIONS =
  'The lockboxes are in the breezeway, across from the office door.';
const HOTEL = {
  id: HOTEL_ID,
  name: 'The Marlo Hotel',
  country: Country.US,
  sms_number: '+15550009999',
  assistant_phone_number: '15550001111',
  internal_phone_number: '+15550002222',
};
const BOX_4: CodeSmsLine = { room: '8', lockbox: '4', code: '*4821' };

function makeService(
  options: {
    hotel?: Record<string, unknown>;
    configuration?: Record<string, unknown> | null;
    codeSms?: DoorLockConfig['code_sms'] | Record<string, unknown>;
    send?: jest.Mock;
    getHotelById?: jest.Mock;
  } = {},
) {
  const getHotelById =
    options.getHotelById ??
    jest.fn().mockResolvedValue({ ...HOTEL, ...options.hotel });
  const getHotelConfigurationByHotelId = jest.fn().mockResolvedValue(
    options.configuration !== undefined
      ? options.configuration
      : {
          hotel_id: HOTEL_ID,
          sms_agent_enabled: false,
          twilio_configuration: TWILIO,
          door_lock_config: {
            code_sms:
              'codeSms' in options
                ? options.codeSms
                : { enabled: true, instructions: INSTRUCTIONS },
          },
        },
  );
  const sendMessage = options.send ?? jest.fn().mockResolvedValue('SM123');
  const service = new CodeSmsService(
    { getHotelById } as unknown as HotelService,
    { getHotelConfigurationByHotelId } as unknown as HotelConfigurationService,
    { sendMessage } as unknown as SMSNotificationService,
  );
  return { service, sendMessage, getHotelById };
}

function sentMessage(sendMessage: jest.Mock): string {
  return sendMessage.mock.calls[0][0].content.message;
}

function loggedText(): string {
  return JSON.stringify([
    (logger.info as jest.Mock).mock.calls,
    (logger.warn as jest.Mock).mock.calls,
    (logger.error as jest.Mock).mock.calls,
  ]);
}

function expectKpi(stat: string) {
  expect(logKpi).toHaveBeenCalledTimes(1);
  expect(logKpi).toHaveBeenCalledWith({
    stat,
    value: 1,
    contextName: 'CodeSmsService.textCodesToCaller',
    clientId: HOTEL.assistant_phone_number,
  });
}

describe('CodeSmsService.textCodesToCaller', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("texts the lockbox code to the caller from the hotel's SMS number", async () => {
    const { service, sendMessage } = makeService();

    await expect(
      service.textCodesToCaller(HOTEL_ID, CALLER, [BOX_4]),
    ).resolves.toBe(true);

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith({
      recipient: '+15552223333',
      content: {
        message:
          'The Marlo Hotel: here is your lockbox code.\n' +
          'Room 8: lockbox 4, code *4821\n' +
          'The lockboxes are in the breezeway, across from the office door.\n' +
          'Please note: this is an automated message — please do not reply.\n' +
          'Enjoy your stay!',
        from: '+15550009999',
        twilioConfiguration: TWILIO,
      },
    });
    expectKpi(KpiStat.DoorLockCodeSmsSent);
    expect(loggedText()).not.toMatch(/2223333|4821/);
  });

  it('texts from DEFAULT_SMS_NUMBER when the hotel uses the default number, even with no SMS number of its own', async () => {
    const { service, sendMessage } = makeService({
      hotel: { sms_number: '' },
      configuration: {
        hotel_id: HOTEL_ID,
        sms_agent_enabled: false,
        twilio_configuration: TWILIO,
        use_default_sms_number: true,
        door_lock_config: {
          code_sms: { enabled: true, instructions: INSTRUCTIONS },
        },
      },
    });

    await expect(
      service.textCodesToCaller(HOTEL_ID, CALLER, [BOX_4]),
    ).resolves.toBe(true);

    expect(sendMessage.mock.calls[0][0].content).toMatchObject({
      from: '+15559990000',
      twilioConfiguration: TWILIO,
    });
  });

  it('lists every box in one text', async () => {
    const { service, sendMessage } = makeService();

    await service.textCodesToCaller(HOTEL_ID, CALLER, [
      { room: '12', lockbox: '4', code: '*1212' },
      { room: '14', lockbox: '6', code: '*1414' },
    ]);

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sentMessage(sendMessage)).toContain(
      'The Marlo Hotel: here are your lockbox codes.\n' +
        'Room 12: lockbox 4, code *1212\n' +
        'Room 14: lockbox 6, code *1414\n',
    );
  });

  it('words a door code as a door code, with or without a room', async () => {
    const { service, sendMessage } = makeService({
      hotel: { name: 'The 1850 Hotel' },
      codeSms: { enabled: true },
    });

    await service.textCodesToCaller(HOTEL_ID, CALLER, [
      { room: '202', code: '5732' },
      { room: null, code: '1850' },
    ]);

    expect(sentMessage(sendMessage)).toBe(
      'The 1850 Hotel: here are your door codes.\n' +
        'Room 202: door code 5732\n' +
        'Door code 1850\n' +
        'Please note: this is an automated message — please do not reply.\n' +
        'Enjoy your stay!',
    );
  });

  it('leaves out the do-not-reply note when guests can text the hotel back', async () => {
    const { service, sendMessage } = makeService({
      configuration: {
        sms_agent_enabled: true,
        twilio_configuration: TWILIO,
        door_lock_config: { code_sms: { enabled: true } },
      },
    });

    await service.textCodesToCaller(HOTEL_ID, CALLER, [BOX_4]);

    expect(sentMessage(sendMessage)).toBe(
      'The Marlo Hotel: here is your lockbox code.\n' +
        'Room 8: lockbox 4, code *4821\n' +
        'Enjoy your stay!',
    );
  });

  it.each([
    ['blank', '   '],
    ['not text, as a hand-written config can hold', 42],
  ])('leaves out instructions that are %s', async (_case, instructions) => {
    const { service, sendMessage } = makeService({
      codeSms: { enabled: true, instructions },
    });

    await service.textCodesToCaller(HOTEL_ID, CALLER, [BOX_4]);

    expect(sentMessage(sendMessage)).toBe(
      'The Marlo Hotel: here is your lockbox code.\n' +
        'Room 8: lockbox 4, code *4821\n' +
        'Please note: this is an automated message — please do not reply.\n' +
        'Enjoy your stay!',
    );
  });

  it.each([
    ['digits only', '15552223333'],
    ['formatted', '+1 (555) 222-3333'],
  ])(
    'sends to the caller number in E.164 when it is %s',
    async (_case, phone) => {
      const { service, sendMessage } = makeService();

      await service.textCodesToCaller(HOTEL_ID, phone, [BOX_4]);

      expect(sendMessage.mock.calls[0][0].recipient).toBe('+15552223333');
    },
  );

  it("texts a UK hotel's caller on a UK number", async () => {
    const { service, sendMessage } = makeService({
      hotel: {
        country: Country.UK,
        sms_number: '+447700900001',
        assistant_phone_number: '447700900002',
        internal_phone_number: '',
      },
    });

    await expect(
      service.textCodesToCaller(HOTEL_ID, '447911123456', [BOX_4]),
    ).resolves.toBe(true);
    expect(sendMessage.mock.calls[0][0].recipient).toBe('+447911123456');
  });

  describe('a hotel that does not text codes', () => {
    it.each([
      ['no configuration', { configuration: null }],
      [
        'no code_sms',
        {
          configuration: {
            twilio_configuration: TWILIO,
            door_lock_config: { source_of_truth: 'daisy' },
          },
        },
      ],
      ['code_sms off', { codeSms: { enabled: false } }],
      ['code_sms null', { codeSms: null }],
      ["enabled stored as the text 'true'", { codeSms: { enabled: 'true' } }],
    ])(
      'answers undefined and sends nothing with %s',
      async (_case, options) => {
        const { service, sendMessage } = makeService(options);

        await expect(
          service.textCodesToCaller(HOTEL_ID, CALLER, [BOX_4]),
        ).resolves.toBeUndefined();
        expect(sendMessage).not.toHaveBeenCalled();
        expect(logKpi).not.toHaveBeenCalled();
      },
    );

    it('answers undefined when the hotel cannot be loaded', async () => {
      const { service, sendMessage } = makeService({
        getHotelById: jest.fn().mockRejectedValue(new Error('db down')),
      });

      await expect(
        service.textCodesToCaller(HOTEL_ID, CALLER, [BOX_4]),
      ).resolves.toBeUndefined();
      expect(sendMessage).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(
        'CodeSmsService: could not load the hotel to text a code',
        { hotelId: HOTEL_ID, error: 'db down' },
      );
    });
  });

  describe('a caller number that is never texted', () => {
    it.each([
      ['no number (not a phone call)', undefined],
      ['a blank number', ''],
      ["a hidden caller ID's stand-in", '266696687'],
      ['a number without its country code', '5552223333'],
      ['a number in another country', '447911123456'],
      ['a number with too many digits', '155522233334'],
      ["the hotel's SMS number", '15550009999'],
      ["the hotel's AI number", '15550001111'],
      ["the hotel's own line", '15550002222'],
    ])('answers false for %s', async (_case, phone) => {
      const { service, sendMessage } = makeService();

      await expect(
        service.textCodesToCaller(HOTEL_ID, phone, [BOX_4]),
      ).resolves.toBe(false);
      expect(sendMessage).not.toHaveBeenCalled();
      expect(logKpi).not.toHaveBeenCalled();
    });

    it('answers false when there is no code to text', async () => {
      const { service, sendMessage } = makeService();

      await expect(
        service.textCodesToCaller(HOTEL_ID, CALLER, []),
      ).resolves.toBe(false);
      expect(sendMessage).not.toHaveBeenCalled();
    });
  });

  it.each([
    ['no SMS number', { hotel: { sms_number: '' } }],
    [
      'no Twilio configuration',
      {
        configuration: {
          door_lock_config: { code_sms: { enabled: true } },
        },
      },
    ],
  ])(
    'counts a hotel with %s as a failed text, and sends nothing',
    async (_case, options) => {
      const { service, sendMessage } = makeService(options);

      await expect(
        service.textCodesToCaller(HOTEL_ID, CALLER, [BOX_4]),
      ).resolves.toBe(false);
      expect(sendMessage).not.toHaveBeenCalled();
      expectKpi(KpiStat.DoorLockCodeSmsFailed);
    },
  );

  it("answers false when Twilio refuses, logging Twilio's reason without the number", async () => {
    const refusal = new TwilioError(
      "Failed to send SMS/MMS: The 'To' number +15552223333 is not a valid phone number.",
    );
    // TwilioError logs itself when created; only what this service logs counts here.
    (logger.error as jest.Mock).mockClear();
    const { service } = makeService({
      send: jest.fn().mockRejectedValue(refusal),
    });

    await expect(
      service.textCodesToCaller(HOTEL_ID, CALLER, [BOX_4]),
    ).resolves.toBe(false);

    expectKpi(KpiStat.DoorLockCodeSmsFailed);
    expect(logger.error).toHaveBeenCalledWith(
      'CodeSmsService: could not text the code',
      {
        hotelId: HOTEL_ID,
        codeCount: 1,
        error:
          "Failed to send SMS/MMS: The 'To' number +[digits] is not a valid phone number.",
      },
    );
    expect(loggedText()).not.toMatch(/2223333|4821/);
  });

  describe('when Twilio is slow', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('answers false once the time limit passes, so the caller is not kept waiting', async () => {
      const { service } = makeService({
        send: jest.fn().mockReturnValue(new Promise(() => {})),
      });

      const texted = service.textCodesToCaller(HOTEL_ID, CALLER, [BOX_4]);
      await jest.advanceTimersByTimeAsync(CODE_SMS_TIMEOUT_MS);

      await expect(texted).resolves.toBe(false);
      expectKpi(KpiStat.DoorLockCodeSmsFailed);
      expect(logger.warn).toHaveBeenCalledWith(
        'CodeSmsService: Twilio did not answer in time, so the agent is told the code was not texted',
        { hotelId: HOTEL_ID, codeCount: 1 },
      );
    });

    it('answers true when Twilio accepts the text within the limit', async () => {
      const { service } = makeService({
        send: jest
          .fn()
          .mockReturnValue(
            new Promise((resolve) =>
              setTimeout(() => resolve('SM1'), CODE_SMS_TIMEOUT_MS - 1),
            ),
          ),
      });

      const texted = service.textCodesToCaller(HOTEL_ID, CALLER, [BOX_4]);
      await jest.advanceTimersByTimeAsync(CODE_SMS_TIMEOUT_MS);

      await expect(texted).resolves.toBe(true);
    });
  });
});

describe('textableGuestNumber', () => {
  const US_HOTEL = HOTEL as unknown as Hotel;
  const UK_HOTEL = { ...HOTEL, country: Country.UK } as unknown as Hotel;

  it.each([
    ['+1 (828) 555-0123', '+18285550123'],
    ['18285550123', '+18285550123'],
    ['828-555-0123', '+18285550123'],
    ['828.555.0123', '+18285550123'],
  ])('reads the US number %s as %s', (phone, expected) => {
    expect(textableGuestNumber(phone, US_HOTEL)).toBe(expected);
  });

  it.each([
    ['+44 7700 900123', '+447700900123'],
    ['07700 900123', '+447700900123'],
    ['7700900123', '+447700900123'],
  ])('reads the UK number %s as %s', (phone, expected) => {
    expect(textableGuestNumber(phone, UK_HOTEL)).toBe(expected);
  });

  it.each([
    ['blank', ''],
    ['missing', undefined],
    ['too short', '555-0123'],
    ['too long', '1828555012345'],
    ['from another country', '+44 7700 900123'],
    ["the hotel's SMS number", '(555) 000-9999'],
    ["the hotel's own line", '555-000-2222'],
  ])('refuses a number that is %s', (_case, phone) => {
    expect(textableGuestNumber(phone, US_HOTEL)).toBeNull();
  });
});
