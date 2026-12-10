/* global afterEach, beforeEach, describe, expect, it, jest */
import { Hotel } from '@/models/Hotel';
import { HotelConfiguration } from '@/models/HotelConfiguration';
import { callForwardingHelper } from '@/services/callForwarding/callForwardingHelper';
import {
  ALERT_CALL_MAX_SECONDS,
  ALERT_REPEAT_WINDOW_MS,
  DEFAULT_EMERGENCY_ALERT_MESSAGE,
  DEFAULT_SAME_DAY_BOOKING_ALERT_MESSAGE,
  EMERGENCY_ALERT_SUMMARY_MAX,
  emergencyAlertMessage,
  emergencyAlertSummary,
  EmergencyPhoneAlertReason,
  EmergencyPhoneAlertService,
  roomsBooked,
  sameDayBookingAlertMessage,
  SameDayBookingPhoneAlertSkip,
  SameDayBookingRoom,
  VAPI_CALL_TIMEOUT_MS,
  VAPI_LOOKUP_TIMEOUT_MS,
} from '@/services/escalation/emergencyPhoneAlertService';
import {
  CallForwardingConfiguration,
  CallForwardingRule,
  SameDayBookingPhoneAlertConfiguration,
} from '@/types/hotelConfiguration';
import { KpiStat, logKpi } from '@/utils/kpiLogger';
import logger from '@/utils/logger';
import dayjs from 'dayjs';
import timezone from 'dayjs/plugin/timezone';
import utc from 'dayjs/plugin/utc';

dayjs.extend(utc);
dayjs.extend(timezone);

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

const TZ = 'America/New_York';
const SESSION_ID = '33333333-3333-4333-8333-333333333333';
const AI_NUMBER_ID = '55b69b90-0000-4000-8000-000000000001';
const CONFIGURED_NUMBER_ID = '77777777-0000-4000-8000-000000000002';
/** As hotels.assistant_phone_number is stored: digits only. */
const AI_NUMBER = '15550001111';
const JOEL = '+15555550101';
const JUSTIN = '+15555550102';
const HEATHER = '+15555550103';
const GUEST = '+15555550199';
const HOTEL = {
  id: 'hotel-getaway',
  name: 'The Getaway',
  timezone: TZ,
  assistant_phone_number: AI_NUMBER,
} as unknown as Hotel;
const SUMMARY = 'Smoke and a fire alarm in townhome 3';

/** Gather's manager-on-duty shape: a day rule per date, and that manager overnight until 8 AM. */
function managerRules(): CallForwardingRule[] {
  const rule = (
    id: string,
    phone: string,
    date: string,
    overnight: boolean,
  ): CallForwardingRule => ({
    id,
    priority: overnight ? 20 : 10,
    phone_number: phone,
    label: id,
    enabled: true,
    conditions: overnight
      ? { specific_dates: [date], time_range: { start: '00:00', end: '08:00' } }
      : { specific_dates: [date] },
  });
  return [
    rule('joel-nov-4', JOEL, '2026-11-04', false),
    rule('joel-nov-4-overnight', JOEL, '2026-11-05', true),
    rule('justin-nov-5', JUSTIN, '2026-11-05', false),
    rule('justin-nov-5-overnight', JUSTIN, '2026-11-06', true),
  ];
}

function forwarding(
  overrides: Partial<CallForwardingConfiguration> = {},
): CallForwardingConfiguration {
  return {
    enabled: true,
    default_phone_number: HEATHER,
    rules: managerRules(),
    emergency_phone_alert: { enabled: true },
    ...overrides,
  };
}

function configurationWith(
  callForwarding: CallForwardingConfiguration | string | null,
): HotelConfiguration {
  return {
    call_forwarding_configuration: callForwarding,
  } as unknown as HotelConfiguration;
}

function setHotelTime(local: string) {
  jest.setSystemTime(dayjs.tz(local, TZ).toDate());
}

describe('EmergencyPhoneAlertService', () => {
  let createOutboundCall: jest.Mock;
  let findPhoneNumberId: jest.Mock;
  let clock: number;
  let service: EmergencyPhoneAlertService;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    setHotelTime('2026-11-04 21:30');
    createOutboundCall = jest.fn().mockResolvedValue({ id: 'call-1' });
    findPhoneNumberId = jest.fn().mockResolvedValue(AI_NUMBER_ID);
    clock = Date.parse('2026-11-05T02:30:00Z');
    service = new EmergencyPhoneAlertService(
      { createOutboundCall, findPhoneNumberId },
      callForwardingHelper,
      () => clock,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  function kpiStats(): string[] {
    return (logKpi as jest.Mock).mock.calls.map(([args]) => args.stat);
  }

  function alert(
    configuration: HotelConfiguration | null = configurationWith(forwarding()),
    sessionId = SESSION_ID,
    summary: string | undefined = SUMMARY,
    callerNumber = GUEST,
  ) {
    return service.alertManager(HOTEL, configuration, {
      sessionId,
      callerNumber,
      summary,
    });
  }

  function placedCall() {
    expect(createOutboundCall).toHaveBeenCalledTimes(1);
    return createOutboundCall.mock.calls[0];
  }

  describe('when the hotel has not turned it on', () => {
    it.each([
      ['no configuration', null],
      ['no call forwarding', configurationWith(null)],
      [
        'no emergency_phone_alert',
        configurationWith(forwarding({ emergency_phone_alert: undefined })),
      ],
      [
        'emergency_phone_alert.enabled false',
        configurationWith(
          forwarding({ emergency_phone_alert: { enabled: false } }),
        ),
      ],
    ])('refuses with %s and phones no one', async (_label, configuration) => {
      await expect(alert(configuration)).resolves.toEqual({
        success: false,
        alerted: false,
        reason: EmergencyPhoneAlertReason.NOT_ENABLED,
      });
      expect(findPhoneNumberId).not.toHaveBeenCalled();
      expect(createOutboundCall).not.toHaveBeenCalled();
      expect(kpiStats()).toEqual([
        KpiStat.EscalationEmergencyPhoneAlertRefused,
      ]);
    });
  });

  describe('when it is on', () => {
    it("phones tonight's manager from the hotel's AI number with the alert", async () => {
      await expect(alert()).resolves.toEqual({
        success: true,
        alerted: true,
        call_id: 'call-1',
      });

      expect(findPhoneNumberId).toHaveBeenCalledWith(AI_NUMBER, {
        timeoutMs: VAPI_LOOKUP_TIMEOUT_MS,
      });
      const [body, options] = placedCall();
      expect(options).toEqual({ timeoutMs: VAPI_CALL_TIMEOUT_MS });
      expect(body.phone_number_id).toBe(AI_NUMBER_ID);
      expect(body.customer_number).toBe(JOEL);
      const expected =
        "This is the AI assistant for The Getaway, with an emergency alert. A guest reported: Smoke and a fire alarm in townhome 3. They were told to call 911. Again: Smoke and a fire alarm in townhome 3. The details are in the hotel's alerts group. Goodbye.";
      expect(body.assistant).toMatchObject({
        firstMessage: expected,
        firstMessageMode: 'assistant-speaks-first',
        firstMessageInterruptionsEnabled: false,
        voicemailDetection: { provider: 'vapi' },
        voicemailMessage: expected,
        endCallPhrases: ['goodbye'],
        maxDurationSeconds: ALERT_CALL_MAX_SECONDS,
        serverMessages: [],
        metadata: {
          source: 'daisy.emergency_phone_alert',
          hotel_id: HOTEL.id,
          session_id: SESSION_ID,
        },
      });
      expect(body.assistant.model.tools).toEqual([{ type: 'endCall' }]);
      expect(body.assistant.model.messages[0].content).toContain(expected);
      expect(body.assistant.hooks).toEqual([
        {
          on: 'customer.speech.timeout',
          options: { timeoutSeconds: 15, triggerMaxCount: 1 },
          do: [{ type: 'tool', tool: { type: 'endCall' } }],
        },
      ]);
      expect(body.assistant_id).toBeUndefined();
      expect(kpiStats()).toEqual([KpiStat.EscalationEmergencyPhoneAlertPlaced]);
    });

    it("logs ids and the manager's last 4 digits, never the summary or a full number", async () => {
      await alert();

      const logged = JSON.stringify(
        [
          ...(logger.info as jest.Mock).mock.calls,
          ...(logger.error as jest.Mock).mock.calls,
        ].filter(([message]) =>
          String(message).startsWith('EmergencyPhoneAlertService'),
        ),
      );
      expect(logged).toContain('call-1');
      expect(logged).toContain('0101');
      expect(logged).not.toContain(JOEL);
      expect(logged).not.toContain('townhome');
    });

    it.each([
      ['the day rule', '2026-11-04 21:30', JOEL],
      ["the night's manager until 8 AM", '2026-11-05 02:00', JOEL],
      ["the next day's manager from 8 AM", '2026-11-05 08:00', JUSTIN],
      ['the default number when no rule matches', '2026-11-08 14:00', HEATHER],
    ])(
      'rings the manager a transfer would ring now: %s',
      async (_label, local, manager) => {
        setHotelTime(local);

        await alert();

        expect(placedCall()[0].customer_number).toBe(manager);
        expect(
          callForwardingHelper.resolveForwardingNumber(forwarding(), TZ),
        ).toBe(manager);
      },
    );

    it('reads a stored JSON string config the same way', async () => {
      await expect(
        alert(configurationWith(JSON.stringify(forwarding()))),
      ).resolves.toMatchObject({ success: true, alerted: true });
      expect(placedCall()[0].customer_number).toBe(JOEL);
    });

    it('uses a configured phone_number_id without asking VAPI for it', async () => {
      await alert(
        configurationWith(
          forwarding({
            emergency_phone_alert: {
              enabled: true,
              phone_number_id: CONFIGURED_NUMBER_ID,
            },
          }),
        ),
      );

      expect(findPhoneNumberId).not.toHaveBeenCalled();
      expect(placedCall()[0].phone_number_id).toBe(CONFIGURED_NUMBER_ID);
    });

    it("looks the hotel's AI number up in VAPI once and reuses it", async () => {
      await alert(undefined, 'session-a');
      await alert(undefined, 'session-b');

      expect(findPhoneNumberId).toHaveBeenCalledTimes(1);
      expect(createOutboundCall).toHaveBeenCalledTimes(2);
      expect(createOutboundCall.mock.calls[1][0].phone_number_id).toBe(
        AI_NUMBER_ID,
      );
    });

    it("reads the hotel's own message, with its name and the summary filled in", async () => {
      await alert(
        configurationWith(
          forwarding({
            emergency_phone_alert: {
              enabled: true,
              message:
                "This is Danny, the AI assistant for {hotel_name}, with an emergency alert. A guest reported: {summary}. They were told to call 911. The details are in the hotel's Attn group.",
            },
          }),
        ),
      );

      expect(placedCall()[0].assistant.firstMessage).toBe(
        "This is Danny, the AI assistant for The Getaway, with an emergency alert. A guest reported: Smoke and a fire alarm in townhome 3. They were told to call 911. The details are in the hotel's Attn group. Goodbye.",
      );
    });

    it('still phones the manager when the agent sent no summary', async () => {
      await alert(undefined, SESSION_ID, '   ');

      expect(placedCall()[0].assistant.firstMessage).toContain(
        'A guest reported: an emergency.',
      );
    });
  });

  describe('one alert per call', () => {
    it('answers a repeat on the same call as already alerted, without phoning again', async () => {
      await alert();

      await expect(alert()).resolves.toEqual({
        success: true,
        alerted: true,
        reason: EmergencyPhoneAlertReason.ALREADY_ALERTED,
      });
      expect(createOutboundCall).toHaveBeenCalledTimes(1);
    });

    it('phones once when a second request comes while the first is being placed', async () => {
      let accept!: (call: unknown) => void;
      createOutboundCall.mockReturnValueOnce(
        new Promise((resolve) => {
          accept = resolve;
        }),
      );

      const first = alert();
      await expect(alert()).resolves.toEqual({
        success: true,
        alerted: true,
        reason: EmergencyPhoneAlertReason.ALREADY_ALERTED,
      });
      accept({ id: 'call-1' });

      await expect(first).resolves.toEqual({
        success: true,
        alerted: true,
        call_id: 'call-1',
      });
      expect(createOutboundCall).toHaveBeenCalledTimes(1);
    });

    it('phones again for another call, or for the same call after the repeat window', async () => {
      await alert(undefined, 'session-a');
      await alert(undefined, 'session-b');
      clock += ALERT_REPEAT_WINDOW_MS + 1;
      await alert(undefined, 'session-a');

      expect(createOutboundCall).toHaveBeenCalledTimes(3);
    });
  });

  describe('refusals and failures never throw', () => {
    it('answers success:false when VAPI refuses the call, and lets the call try again', async () => {
      createOutboundCall.mockRejectedValueOnce(
        Object.assign(
          new Error(
            "Couldn't Create Twilio Call. 'To' +15555550101 is invalid",
          ),
          { statusCode: 400 },
        ),
      );

      await expect(alert()).resolves.toEqual({
        success: false,
        alerted: false,
        reason: EmergencyPhoneAlertReason.CALL_FAILED,
      });
      expect(kpiStats()).toEqual([KpiStat.EscalationEmergencyPhoneAlertFailed]);
      expect(
        JSON.stringify((logger.error as jest.Mock).mock.calls),
      ).not.toContain(JOEL);

      await expect(alert()).resolves.toMatchObject({
        success: true,
        alerted: true,
      });
      // The looked-up id is dropped after a refusal, in case it was stale.
      expect(findPhoneNumberId).toHaveBeenCalledTimes(2);
    });

    it('answers success:false when VAPI times out', async () => {
      createOutboundCall.mockRejectedValueOnce(
        Object.assign(new Error('timeout of 6000ms exceeded'), {
          statusCode: 502,
        }),
      );

      await expect(alert()).resolves.toMatchObject({
        success: false,
        reason: EmergencyPhoneAlertReason.CALL_FAILED,
      });
    });

    it("answers success:false when VAPI's phone numbers can't be read", async () => {
      findPhoneNumberId.mockRejectedValueOnce(new Error('Network Error'));

      await expect(alert()).resolves.toEqual({
        success: false,
        alerted: false,
        reason: EmergencyPhoneAlertReason.CALL_FAILED,
      });
      expect(createOutboundCall).not.toHaveBeenCalled();
    });

    it("refuses when VAPI has no number matching the hotel's AI number", async () => {
      findPhoneNumberId.mockResolvedValueOnce(null);

      await expect(alert()).resolves.toEqual({
        success: false,
        alerted: false,
        reason: EmergencyPhoneAlertReason.AI_NUMBER_NOT_IN_VAPI,
      });
      expect(createOutboundCall).not.toHaveBeenCalled();
      expect(kpiStats()).toEqual([KpiStat.EscalationEmergencyPhoneAlertFailed]);
    });

    it.each([
      ['call forwarding is off', forwarding({ enabled: false })],
      [
        'the number is not E.164',
        forwarding({ rules: [], default_phone_number: '828-555-0100' }),
      ],
      [
        'the stored rules are unreadable',
        {
          ...forwarding(),
          rules: undefined,
        } as unknown as CallForwardingConfiguration,
      ],
    ])(
      'refuses with no_manager_number when %s',
      async (_label, callForwarding) => {
        await expect(alert(configurationWith(callForwarding))).resolves.toEqual(
          {
            success: false,
            alerted: false,
            reason: EmergencyPhoneAlertReason.NO_MANAGER_NUMBER,
          },
        );
        expect(createOutboundCall).not.toHaveBeenCalled();
      },
    );

    it("refuses to phone the hotel's own AI number", async () => {
      await expect(
        alert(
          configurationWith(
            forwarding({ rules: [], default_phone_number: `+${AI_NUMBER}` }),
          ),
        ),
      ).resolves.toEqual({
        success: false,
        alerted: false,
        reason: EmergencyPhoneAlertReason.MANAGER_NUMBER_IS_HOTEL_LINE,
      });
      expect(createOutboundCall).not.toHaveBeenCalled();
    });

    it("refuses when the caller is the hotel's own AI number (an alert forwarded back to the agent)", async () => {
      await expect(
        alert(undefined, SESSION_ID, SUMMARY, `+${AI_NUMBER}`),
      ).resolves.toEqual({
        success: false,
        alerted: false,
        reason: EmergencyPhoneAlertReason.CALLER_IS_HOTEL_LINE,
      });
      expect(findPhoneNumberId).not.toHaveBeenCalled();
      expect(createOutboundCall).not.toHaveBeenCalled();
      expect(kpiStats()).toEqual([
        KpiStat.EscalationEmergencyPhoneAlertRefused,
      ]);
    });

    it('still phones the manager when the manager is the caller', async () => {
      await expect(
        alert(undefined, SESSION_ID, SUMMARY, JOEL),
      ).resolves.toMatchObject({ success: true, alerted: true });
      expect(placedCall()[0].customer_number).toBe(JOEL);
    });
  });
});

describe('emergencyAlertSummary', () => {
  it('says phone numbers and codes as "a number", keeping hotel and room numbers', () => {
    expect(
      emergencyAlertSummary(
        'Guest at (828) 555-0123 smells gas in room 204 at The 1850, door code 482915.',
      ),
    ).toBe(
      'Guest at a number smells gas in room 204 at The 1850, door code a number',
    );
  });

  it('keeps one plain line without markup or placeholders', () => {
    expect(
      emergencyAlertSummary(' Fire <b>alarm</b>\n in {summary} lobby!! '),
    ).toBe('Fire b alarm /b in summary lobby');
  });

  it('cuts a long report at a word', () => {
    const long = `Chest pain ${'and more detail '.repeat(40)}`;
    const summary = emergencyAlertSummary(long);
    expect(summary.length).toBeLessThanOrEqual(EMERGENCY_ALERT_SUMMARY_MAX);
    expect(long.startsWith(summary)).toBe(true);
    expect(summary.endsWith(' ')).toBe(false);
  });

  it('cuts a report with no spaces at the limit', () => {
    expect(emergencyAlertSummary('x'.repeat(400))).toHaveLength(
      EMERGENCY_ALERT_SUMMARY_MAX,
    );
  });

  it('says "goodbye" as "bye", since that word hangs up the alert call', () => {
    expect(
      emergencyAlertSummary('Guest said goodbye, then Good-bye, and fainted'),
    ).toBe('Guest said bye, then bye, and fainted');
  });

  it('falls back to "an emergency" for a blank report', () => {
    expect(emergencyAlertSummary(undefined)).toBe('an emergency');
    expect(emergencyAlertSummary(' . ')).toBe('an emergency');
  });
});

describe('emergencyAlertMessage', () => {
  it('uses the default when the hotel sets no message', () => {
    expect(emergencyAlertMessage('The Haven Hotel', 'A fire', null)).toBe(
      DEFAULT_EMERGENCY_ALERT_MESSAGE.split('{hotel_name}')
        .join('The Haven Hotel')
        .split('{summary}')
        .join('A fire'),
    );
  });

  it('always ends in goodbye, so the call hangs up after it', () => {
    expect(
      emergencyAlertMessage('The Haven Hotel', 'A fire', 'Alert: {summary}.'),
    ).toBe('Alert: A fire. Goodbye.');
  });

  it('says goodbye only at the end when the report says it too', () => {
    expect(
      emergencyAlertMessage(
        'The Haven Hotel',
        'Guest said goodbye and fainted',
        'Alert: {summary}.',
      ),
    ).toBe('Alert: Guest said bye and fainted. Goodbye.');
  });

  it("keeps goodbye last when a long message is cut to VAPI's limit", () => {
    const message = emergencyAlertMessage(
      'The Haven Hotel',
      'smoke '.repeat(60),
      'A: {summary}. B: {summary}. C: {summary}. D: {summary}. Goodbye.',
    );

    expect(message.length).toBeLessThanOrEqual(1000);
    expect(message.endsWith(' Goodbye.')).toBe(true);
    expect(message.toLowerCase().split('goodbye')).toHaveLength(2);
  });
});

describe('EmergencyPhoneAlertService.alertSameDayBooking', () => {
  const BOOKING_ID = 'BK12345';
  let createOutboundCall: jest.Mock;
  let findPhoneNumberId: jest.Mock;
  let clock: number;
  let service: EmergencyPhoneAlertService;

  /** Sets the hotel's local time for both the service's clock and the forwarding rules. */
  function at(local: string) {
    setHotelTime(local);
    clock = dayjs.tz(local, TZ).valueOf();
  }

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    at('2026-11-05 14:00');
    createOutboundCall = jest.fn().mockResolvedValue({ id: 'call-1' });
    findPhoneNumberId = jest.fn().mockResolvedValue(AI_NUMBER_ID);
    service = new EmergencyPhoneAlertService(
      { createOutboundCall, findPhoneNumberId },
      callForwardingHelper,
      () => clock,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  function kpiStats(): string[] {
    return (logKpi as jest.Mock).mock.calls.map(([args]) => args.stat);
  }

  function withAlert(
    alert: SameDayBookingPhoneAlertConfiguration | null | undefined = {
      enabled: true,
    },
  ): HotelConfiguration {
    return configurationWith(
      forwarding({
        emergency_phone_alert: undefined,
        same_day_booking_phone_alert: alert,
      }),
    );
  }

  function room(
    overrides: Partial<SameDayBookingRoom> = {},
  ): SameDayBookingRoom {
    return {
      booking_id: BOOKING_ID,
      check_in: new Date('2026-11-05T00:00:00Z'),
      room_type: 'Adventurer King',
      customer: { first_name: 'Ada', last_name: 'Lovelace' },
      ...overrides,
    };
  }

  function alertBooking(
    rooms: SameDayBookingRoom[] = [room()],
    configuration: HotelConfiguration | null = withAlert(),
  ) {
    return service.alertSameDayBooking(HOTEL, configuration, rooms);
  }

  function placedCall() {
    expect(createOutboundCall).toHaveBeenCalledTimes(1);
    return createOutboundCall.mock.calls[0];
  }

  describe('when the hotel has not turned it on', () => {
    it.each([
      ['no configuration', null],
      ['no call forwarding', configurationWith(null)],
      [
        'only the emergency alert',
        configurationWith(
          forwarding({ emergency_phone_alert: { enabled: true } }),
        ),
      ],
      [
        'same_day_booking_phone_alert.enabled false',
        withAlert({ enabled: false }),
      ],
    ])(
      'phones no one, counts nothing and logs nothing with %s',
      async (_label, configuration) => {
        await expect(alertBooking([room()], configuration)).resolves.toEqual({
          success: false,
          alerted: false,
          reason: SameDayBookingPhoneAlertSkip.NOT_ENABLED,
        });
        expect(findPhoneNumberId).not.toHaveBeenCalled();
        expect(createOutboundCall).not.toHaveBeenCalled();
        expect(logKpi).not.toHaveBeenCalled();
        expect(logger.info).not.toHaveBeenCalled();
      },
    );
  });

  describe('when it is on', () => {
    it('phones the manager on duty about a booking for tonight', async () => {
      await expect(alertBooking()).resolves.toEqual({
        success: true,
        alerted: true,
        call_id: 'call-1',
      });

      const [body, options] = placedCall();
      expect(options).toEqual({ timeoutMs: VAPI_CALL_TIMEOUT_MS });
      expect(body.phone_number_id).toBe(AI_NUMBER_ID);
      expect(body.customer_number).toBe(JUSTIN);
      const expected =
        "This is the AI assistant for The Getaway. A same-day booking just came in at The Getaway for Ada Lovelace, Adventurer King. Again: a same-day booking for Ada Lovelace, Adventurer King, arriving today. The details are in the hotel's alerts channel. Goodbye.";
      expect(body.assistant).toMatchObject({
        name: 'Same-day booking alert',
        firstMessage: expected,
        firstMessageInterruptionsEnabled: false,
        voicemailMessage: expected,
        endCallPhrases: ['goodbye'],
        serverMessages: [],
        metadata: {
          source: 'daisy.same_day_booking_phone_alert',
          hotel_id: HOTEL.id,
          booking_id: BOOKING_ID,
        },
      });
      expect(body.assistant.model.messages[0].content).toContain(
        `You have just read this same-day booking alert to the hotel's manager on duty: "${expected}"`,
      );
      expect(kpiStats()).toEqual([
        KpiStat.EscalationSameDayBookingPhoneAlertPlaced,
      ]);
    });

    it.each([
      ['12:00', '2026-11-05 12:00', true],
      ['16:59', '2026-11-05 16:59', true],
      ['11:59', '2026-11-05 11:59', false],
      ['17:00', '2026-11-05 17:00', false],
      ['09:00', '2026-11-05 09:00', false],
    ])(
      'phones only from 12:00 to 16:59 hotel time by default: %s',
      async (_label, local, phones) => {
        at(local);

        const result = await alertBooking();

        expect(createOutboundCall).toHaveBeenCalledTimes(phones ? 1 : 0);
        if (!phones) {
          expect(result).toEqual({
            success: false,
            alerted: false,
            reason: SameDayBookingPhoneAlertSkip.OUTSIDE_HOURS,
          });
          expect(logKpi).not.toHaveBeenCalled();
        }
      },
    );

    it("uses the hotel's own hours", async () => {
      const configuration = withAlert({
        enabled: true,
        time_range: { start: '09:00', end: '12:00' },
      });

      at('2026-11-05 09:30');
      await expect(
        alertBooking([room()], configuration),
      ).resolves.toMatchObject({
        alerted: true,
      });
      at('2026-11-05 14:00');
      await expect(
        alertBooking([room({ booking_id: 'BK2' })], configuration),
      ).resolves.toMatchObject({
        reason: SameDayBookingPhoneAlertSkip.OUTSIDE_HOURS,
      });
      expect(createOutboundCall).toHaveBeenCalledTimes(1);
    });

    it('skips a stay that does not start today in the hotel timezone', async () => {
      const lateEvening = withAlert({
        enabled: true,
        time_range: { start: '20:00', end: '23:59' },
      });
      // 21:30 on Nov 4 in New York is already Nov 5 in UTC.
      at('2026-11-04 21:30');

      await expect(
        alertBooking(
          [room({ check_in: new Date('2026-11-05T00:00:00Z') })],
          lateEvening,
        ),
      ).resolves.toEqual({
        success: false,
        alerted: false,
        reason: SameDayBookingPhoneAlertSkip.NOT_SAME_DAY,
      });
      expect(createOutboundCall).not.toHaveBeenCalled();

      await expect(
        alertBooking([room({ check_in: '2026-11-04' })], lateEvening),
      ).resolves.toMatchObject({ alerted: true });
      expect(placedCall()[0].customer_number).toBe(JOEL);
      expect(logKpi).toHaveBeenCalledTimes(1);
    });

    it('makes one call for a multi-room booking, naming the main guest and every room arriving today', async () => {
      await alertBooking([
        room({
          booking_id: `${BOOKING_ID}_3`,
          room_type: 'Queen',
          customer: { first_name: 'Grace', last_name: 'Hopper' },
        }),
        room({ booking_id: `${BOOKING_ID}_1` }),
        room({ booking_id: `${BOOKING_ID}_2` }),
        room({
          booking_id: `${BOOKING_ID}_4`,
          room_type: 'Suite',
          check_in: new Date('2026-11-06T00:00:00Z'),
        }),
      ]);

      const [body] = placedCall();
      expect(body.assistant.firstMessage).toContain(
        'for Ada Lovelace, 3 rooms: 2 Adventurer King and 1 Queen.',
      );
      expect(body.assistant.firstMessage).not.toContain('Suite');
      expect(body.assistant.metadata.booking_id).toBe(`${BOOKING_ID}_1`);
    });

    it("reads the hotel's own message", async () => {
      await alertBooking(
        [room()],
        withAlert({
          enabled: true,
          message:
            'Danny here for {hotel_name}: same-day booking for {guest_name}, {room_type}.',
        }),
      );

      expect(placedCall()[0].assistant.firstMessage).toBe(
        'Danny here for The Getaway: same-day booking for Ada Lovelace, Adventurer King. Goodbye.',
      );
    });

    it('uses a configured phone_number_id without asking VAPI for it', async () => {
      await alertBooking(
        [room()],
        withAlert({ enabled: true, phone_number_id: CONFIGURED_NUMBER_ID }),
      );

      expect(findPhoneNumberId).not.toHaveBeenCalled();
      expect(placedCall()[0].phone_number_id).toBe(CONFIGURED_NUMBER_ID);
    });

    it('phones once per booking', async () => {
      await alertBooking();

      await expect(alertBooking()).resolves.toEqual({
        success: true,
        alerted: true,
        reason: EmergencyPhoneAlertReason.ALREADY_ALERTED,
      });
      await alertBooking([room({ booking_id: 'BK99999' })]);
      expect(createOutboundCall).toHaveBeenCalledTimes(2);
    });

    it("never logs the guest's name or the manager's full number", async () => {
      await alertBooking();

      const logged = JSON.stringify(
        [
          ...(logger.info as jest.Mock).mock.calls,
          ...(logger.error as jest.Mock).mock.calls,
        ].filter(([message]) =>
          String(message).startsWith('EmergencyPhoneAlertService'),
        ),
      );
      expect(logged).toContain(BOOKING_ID);
      expect(logged).toContain('0102');
      expect(logged).not.toContain(JUSTIN);
      expect(logged).not.toContain('Lovelace');
    });
  });

  describe('refusals and failures never throw', () => {
    it('counts a VAPI failure and lets the booking try again', async () => {
      createOutboundCall.mockRejectedValueOnce(
        Object.assign(new Error('timeout of 6000ms exceeded'), {
          statusCode: 502,
        }),
      );

      await expect(alertBooking()).resolves.toEqual({
        success: false,
        alerted: false,
        reason: EmergencyPhoneAlertReason.CALL_FAILED,
      });
      expect(kpiStats()).toEqual([
        KpiStat.EscalationSameDayBookingPhoneAlertFailed,
      ]);

      await expect(alertBooking()).resolves.toMatchObject({ alerted: true });
    });

    it('refuses when no manager number resolves now', async () => {
      await expect(
        alertBooking(
          [room()],
          configurationWith(
            forwarding({
              enabled: false,
              same_day_booking_phone_alert: { enabled: true },
            }),
          ),
        ),
      ).resolves.toEqual({
        success: false,
        alerted: false,
        reason: EmergencyPhoneAlertReason.NO_MANAGER_NUMBER,
      });
      expect(kpiStats()).toEqual([
        KpiStat.EscalationSameDayBookingPhoneAlertRefused,
      ]);
    });

    it('answers not_same_day for a booking with no rooms', async () => {
      await expect(alertBooking([])).resolves.toEqual({
        success: false,
        alerted: false,
        reason: SameDayBookingPhoneAlertSkip.NOT_SAME_DAY,
      });
      expect(createOutboundCall).not.toHaveBeenCalled();
    });

    it('answers call_failed for a configuration it cannot read', async () => {
      await expect(
        alertBooking(
          [room()],
          withAlert({
            enabled: true,
            message: 42,
          } as unknown as SameDayBookingPhoneAlertConfiguration),
        ),
      ).resolves.toMatchObject({
        success: false,
        reason: EmergencyPhoneAlertReason.CALL_FAILED,
      });
      expect(createOutboundCall).not.toHaveBeenCalled();
    });
  });
});

describe('roomsBooked', () => {
  it.each([
    [['King Suite'], 'King Suite'],
    [['King Suite', 'King Suite'], '2 rooms, King Suite'],
    [['King', 'Queen', 'King'], '3 rooms: 2 King and 1 Queen'],
    [['King', 'Queen', 'Suite'], '3 rooms: 1 King, 1 Queen and 1 Suite'],
    [['King', ''], '2 rooms: 1 King'],
    [[null, undefined], '2 rooms'],
    [[], ''],
  ])('reads %j as "%s"', (roomTypes, expected) => {
    expect(roomsBooked(roomTypes)).toBe(expected);
  });
});

describe('sameDayBookingAlertMessage', () => {
  it('uses the default when the hotel sets no message', () => {
    expect(
      sameDayBookingAlertMessage('The 1850', 'Ada Lovelace', ['Adventurer']),
    ).toBe(
      DEFAULT_SAME_DAY_BOOKING_ALERT_MESSAGE.split('{hotel_name}')
        .join('The 1850')
        .split('{guest_name}')
        .join('Ada Lovelace')
        .split('{room_type}')
        .join('Adventurer'),
    );
  });

  it('reads a missing guest name and room type in plain words', () => {
    expect(
      sameDayBookingAlertMessage(
        'The 1850',
        '  ',
        [null],
        '{guest_name}, {room_type}.',
      ),
    ).toBe('a guest, a room. Goodbye.');
  });

  it('keeps markup, numbers and "goodbye" out of what the guest typed', () => {
    expect(
      sameDayBookingAlertMessage(
        'The 1850',
        'Goodbye <b>Ada</b> 8285550123',
        ['Adventurer'],
        '{guest_name}.',
      ),
    ).toBe('bye b Ada /b a number. Goodbye.');
  });
});
