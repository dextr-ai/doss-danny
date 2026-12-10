/* global describe, expect, it, jest, setImmediate */
import { EscalationStatus } from '@/dtos/enum/EscalationStatus';
import { Escalation } from '@/models/Escalations';
import { Hotel } from '@/models/Hotel';
import { HotelConfiguration } from '@/models/HotelConfiguration';
import { UrgentAlert, UrgentAlertStatus } from '@/models/UrgentAlert';
import { callForwardingHelper } from '@/services/callForwarding/callForwardingHelper';
import {
  ackToken,
  AlertPhone,
  roundNote,
  UrgentAlertDeps,
  UrgentAlertService,
  UrgentAlertSkip,
} from '@/services/escalation/urgentAlertService';
import {
  CallForwardingConfiguration,
  UrgentAlertConfiguration,
} from '@/types/hotelConfiguration';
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

const HOTEL_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_ID = '33333333-3333-4333-8333-333333333333';
const ESCALATION_ID = '44444444-4444-4444-8444-444444444444';
/** As hotels.assistant_phone_number is stored: digits only. */
const AI_NUMBER = '15550001111';
const MANAGER = '+15555550101';
const OTHER_MANAGER = '+15555550102';
const HEATHER = '+15555550103';
const NATE = '+15555550104';
const OTHER_HOTEL_ID = '22222222-2222-4222-8222-222222222222';
const GUEST = '+18283015780';
const SECRET = 'test-secret';

const hotel = {
  id: HOTEL_ID,
  name: 'The 1850 Hotel',
  timezone: 'America/New_York',
  assistant_phone_number: AI_NUMBER,
  sms_number: `+${AI_NUMBER}`,
  telegram_check_in_group_id: '-100123',
} as unknown as Hotel;

const otherHotel = {
  id: OTHER_HOTEL_ID,
  name: 'The Windmoor Hotel',
  timezone: 'America/New_York',
  assistant_phone_number: '15550002222',
} as unknown as Hotel;

function otherHotelConfiguration(manager = OTHER_MANAGER): HotelConfiguration {
  return {
    hotel_id: OTHER_HOTEL_ID,
    call_forwarding_configuration: {
      enabled: true,
      default_phone_number: manager,
      rules: [],
    },
  } as unknown as HotelConfiguration;
}

function configurationWith(
  urgent: UrgentAlertConfiguration | null,
  overrides: Partial<CallForwardingConfiguration> = {},
): HotelConfiguration {
  return {
    hotel_id: HOTEL_ID,
    twilio_configuration: { twilioAccountSid: 'AC1', twilioAuthToken: 't' },
    call_forwarding_configuration: {
      enabled: true,
      default_phone_number: MANAGER,
      rules: [],
      urgent_alert: urgent,
      ...overrides,
    },
  } as unknown as HotelConfiguration;
}

const ON: UrgentAlertConfiguration = {
  enabled: true,
  backup_contacts: [{ name: 'Heather Hunter', phone_number: HEATHER }],
};

/** Gather's chain: the manager, the other area's manager, Heather, Nate. */
const CHAIN: UrgentAlertConfiguration = {
  enabled: true,
  other_area_hotel_id: OTHER_HOTEL_ID,
  backup_contacts: [
    { name: 'Heather Hunter', phone_number: HEATHER },
    { name: 'Nate Winkler', phone_number: NATE },
  ],
};

class InMemoryUrgentAlerts {
  rows = new Map<string, UrgentAlert>();

  /** Like the table's unique index: one active alert per hotel and session. */
  async create(alert: UrgentAlert) {
    const taken = [...this.rows.values()].some(
      (row) =>
        row.hotel_id === alert.hotel_id &&
        row.session_id === alert.session_id &&
        row.status === UrgentAlertStatus.ACTIVE,
    );
    if (alert.session_id && taken) return null;
    this.rows.set(alert.id, { ...alert });
    return { ...alert };
  }
  async setEscalation(id: string, escalationId: string) {
    this.rows.get(id)!.escalation_id = escalationId;
  }
  async findById(id: string) {
    const row = this.rows.get(id);
    return row ? { ...row } : null;
  }
  async findActiveForSession(hotelId: string, sessionId: string) {
    return (
      [...this.rows.values()].find(
        (row) =>
          row.hotel_id === hotelId &&
          row.session_id === sessionId &&
          row.status === UrgentAlertStatus.ACTIVE,
      ) ?? null
    );
  }
  private free(row: UrgentAlert, now: Date) {
    return (
      row.status === UrgentAlertStatus.ACTIVE &&
      row.next_run_at <= now &&
      (!row.lease_until || row.lease_until < now)
    );
  }
  async claim(id: string, owner: string, now: Date, leaseUntil: Date) {
    const row = this.rows.get(id);
    if (!row || !this.free(row, now)) return null;
    row.lease_until = leaseUntil;
    row.lease_owner = owner;
    return { ...row };
  }
  async findDueIds(now: Date) {
    return [...this.rows.values()]
      .filter((row) => this.free(row, now))
      .map((row) => row.id);
  }
  async saveProgress(id: string, owner: string, data: Partial<UrgentAlert>) {
    const row = this.rows.get(id);
    if (
      !row ||
      row.status !== UrgentAlertStatus.ACTIVE ||
      row.lease_owner !== owner
    ) {
      return false;
    }
    Object.assign(row, data);
    return true;
  }
  async finish(
    id: string,
    status: UrgentAlertStatus,
    data: { acknowledged_by?: string | null },
    now: Date,
  ) {
    const row = this.rows.get(id);
    if (!row || row.status !== UrgentAlertStatus.ACTIVE) return null;
    row.status = status;
    row.lease_until = null;
    row.lease_owner = null;
    if (status === UrgentAlertStatus.ACKNOWLEDGED) {
      row.acknowledged_at = now;
      row.acknowledged_by = data.acknowledged_by ?? null;
    }
    return { ...row };
  }
}

function escalationRow(overrides: Partial<Escalation> = {}): Escalation {
  return {
    id: ESCALATION_ID,
    hotel_id: HOTEL_ID,
    session_id: SESSION_ID,
    full_name: 'Toby Cole',
    phone_number: GUEST,
    message: 'Guest locked out at the entrance.',
    status: EscalationStatus.OPEN,
    external_message_id: '160',
    created_at: new Date('2026-12-08T06:14:53Z'),
    updated_at: new Date('2026-12-08T06:14:53Z'),
    ...overrides,
  } as Escalation;
}

interface Harness {
  service: UrgentAlertService;
  alerts: InMemoryUrgentAlerts;
  escalations: Map<string, Escalation>;
  calls: { to: string; twiml: string }[];
  texts: { to: string; message: string }[];
  notes: { text: string; replyTo?: string }[];
  edits: string[];
  clock: { now: Date };
  setConfiguration: (configuration: HotelConfiguration | null) => void;
  setOtherConfiguration: (configuration: HotelConfiguration) => void;
  onCall: (handler: (to: string, index: number) => string) => void;
  onText: (handler: () => void) => void;
  createEscalation: jest.Mock;
}

function harness(
  configuration: HotelConfiguration | null,
  existing: Escalation[] = [escalationRow()],
): Harness {
  const alerts = new InMemoryUrgentAlerts();
  const escalations = new Map(existing.map((row) => [row.id, { ...row }]));
  const calls: { to: string; twiml: string }[] = [];
  const texts: { to: string; message: string }[] = [];
  const notes: { text: string; replyTo?: string }[] = [];
  const edits: string[] = [];
  const clock = { now: new Date('2026-12-08T06:16:00Z') };
  let currentConfiguration = configuration;
  let otherConfiguration = otherHotelConfiguration();
  let callHandler: (to: string, index: number) => string = () => 'no-answer';
  let textHandler: () => void = () => {};
  const statuses = new Map<string, string>();

  const phone: AlertPhone = {
    async placeCall(_account, params) {
      const sid = `CA${calls.length}`;
      calls.push({ to: params.to, twiml: params.twiml });
      statuses.set(sid, callHandler(params.to, calls.length - 1));
      return sid;
    },
    async callStatus(_account, sid) {
      return statuses.get(sid) ?? 'no-answer';
    },
  };
  const createEscalation = jest.fn(async (input) => {
    const row = escalationRow({
      ...input,
      id: '55555555-5555-4555-8555-555555555555',
      external_message_id: '161',
    });
    escalations.set(row.id, row);
    return row;
  });

  const deps: UrgentAlertDeps = {
    repository: alerts as unknown as UrgentAlertDeps['repository'],
    escalations: {
      findById: async (id: string) => escalations.get(id) ?? null,
      findEscalationBySessionId: async (sessionId: string) =>
        [...escalations.values()].filter((row) => row.session_id === sessionId),
      transitionStatus: async (id, from, to) => {
        const row = escalations.get(id);
        if (!row || !from.includes(row.status)) return null;
        row.status = to;
        return row;
      },
    } as UrgentAlertDeps['escalations'],
    createEscalation,
    getHotel: async (hotelId) =>
      hotelId === OTHER_HOTEL_ID ? otherHotel : hotel,
    getConfiguration: async (hotelId) =>
      hotelId === OTHER_HOTEL_ID ? otherConfiguration : currentConfiguration,
    forwarding: callForwardingHelper,
    phone,
    sms: {
      sendMessage: async (payload) => {
        textHandler();
        texts.push({
          to: payload.recipient as string,
          message: (payload.content as { message: string }).message,
        });
        return 'SM1';
      },
    },
    postNote: async (_hotel, escalation, text) => {
      notes.push({ text, replyTo: escalation?.external_message_id });
    },
    editAlert: async (_hotelId, _messageId, text) => {
      edits.push(text);
      return { updated: true };
    },
    publicUrl: () => 'https://daisy.example',
    secret: () => SECRET,
    now: () => clock.now,
    sleep: async (ms) => {
      clock.now = new Date(clock.now.getTime() + ms);
    },
  };
  return {
    service: new UrgentAlertService(deps),
    alerts,
    escalations,
    calls,
    texts,
    notes,
    edits,
    clock,
    setConfiguration: (next) => {
      currentConfiguration = next;
    },
    setOtherConfiguration: (next) => {
      otherConfiguration = next;
    },
    onCall: (handler) => {
      callHandler = handler;
    },
    onText: (handler) => {
      textHandler = handler;
    },
    createEscalation,
  };
}

const REQUEST = {
  sessionId: SESSION_ID,
  sessionType: 'CALL',
  callerNumber: GUEST,
  summary:
    'Guest locked out at the building entrance; the verification code never arrived.',
  guestName: 'Toby Cole',
  room: '308',
  transferAttempted: true,
};

/** Lets the background run go until the alert leaves ACTIVE or nothing changes any more. */
async function settle(h: Harness) {
  for (let i = 0; i < 2000; i++) {
    await new Promise((resolve) => setImmediate(resolve));
    const active = [...h.alerts.rows.values()].some(
      (row) => row.status === UrgentAlertStatus.ACTIVE,
    );
    if (!active) return;
  }
}

describe('UrgentAlertService.start', () => {
  it('does nothing for a hotel that has not switched it on', async () => {
    for (const urgent of [null, { enabled: false }]) {
      const h = harness(configurationWith(urgent));
      const result = await h.service.start(
        hotel,
        configurationWith(urgent),
        REQUEST,
      );
      expect(result).toEqual({
        success: true,
        started: false,
        reason: UrgentAlertSkip.NOT_ENABLED,
      });
      expect(h.alerts.rows.size).toBe(0);
      expect(h.calls).toHaveLength(0);
    }
  });

  it('does nothing without a Twilio account', async () => {
    const configuration = {
      ...configurationWith(ON),
      twilio_configuration: null,
    } as unknown as HotelConfiguration;
    const h = harness(configuration);
    const result = await h.service.start(hotel, configuration, REQUEST);
    expect(result).toMatchObject({
      started: false,
      reason: UrgentAlertSkip.NO_TWILIO,
    });
  });

  it("never runs for a report from the hotel's own AI number", async () => {
    const h = harness(configurationWith(ON));
    const result = await h.service.start(hotel, configurationWith(ON), {
      ...REQUEST,
      callerNumber: `+${AI_NUMBER}`,
    });
    expect(result).toMatchObject({
      started: false,
      reason: UrgentAlertSkip.CALLER_IS_HOTEL_LINE,
    });
  });

  it('starts one alert per conversation', async () => {
    const h = harness(configurationWith({ ...ON, max_minutes: 10 }));
    h.onCall(() => 'no-answer');
    const first = await h.service.start(hotel, configurationWith(ON), REQUEST);
    const second = await h.service.start(hotel, configurationWith(ON), REQUEST);
    expect(first).toMatchObject({ started: true });
    expect(second).toMatchObject({
      started: false,
      reason: UrgentAlertSkip.ALREADY_RUNNING,
    });
    await settle(h);
  });

  it('starts one alert when the agent reports twice at once', async () => {
    const h = harness(configurationWith({ ...ON, max_minutes: 10 }), []);
    const results = await Promise.all([
      h.service.start(hotel, configurationWith(ON), REQUEST),
      h.service.start(hotel, configurationWith(ON), REQUEST),
    ]);
    expect(results.filter((result) => result.started)).toHaveLength(1);
    expect(results).toContainEqual({
      success: true,
      started: false,
      reason: UrgentAlertSkip.ALREADY_RUNNING,
    });
    expect(h.createEscalation).toHaveBeenCalledTimes(1);
    await settle(h);
  });

  it("posts a new handoff when the conversation's last one is already closed", async () => {
    const h = harness(configurationWith({ ...ON, max_minutes: 10 }), [
      escalationRow({ status: EscalationStatus.DONE }),
    ]);
    const started = await h.service.start(
      hotel,
      configurationWith(ON),
      REQUEST,
    );
    expect(h.createEscalation).toHaveBeenCalledTimes(1);
    expect(
      h.alerts.rows.get((started as { alert_id: string }).alert_id)!
        .escalation_id,
    ).toBe('55555555-5555-4555-8555-555555555555');
    await settle(h);
    // The closed handoff did not count as a confirmation: the calls went out.
    expect(h.calls.length).toBeGreaterThan(0);
  });

  it("posts a handoff when the agent hasn't", async () => {
    const h = harness(configurationWith({ ...ON, max_minutes: 10 }), []);
    await h.service.start(hotel, configurationWith(ON), REQUEST);
    expect(h.createEscalation).toHaveBeenCalledWith(
      expect.objectContaining({
        full_name: 'Toby Cole',
        phone_number: GUEST,
        status: EscalationStatus.OPEN,
        session_id: SESSION_ID,
        message: expect.stringMatching(/^URGENT: Guest locked out/),
      }),
      hotel,
      'CALL',
    );
    await settle(h);
  });
});

describe('UrgentAlertService rounds', () => {
  it("calls the manager, the other area's manager, then each backup, texting each person, and repeats until it gives up", async () => {
    const h = harness(configurationWith({ ...CHAIN, max_minutes: 15 }));
    await h.service.start(hotel, configurationWith(CHAIN), REQUEST);
    await settle(h);

    // Round 1: the manager once more (the transfer was the first call), the
    // other area's manager twice, Heather, Nate. Round 2, 10 minutes later:
    // each of them once. Then the 15 minutes are up.
    expect(h.calls.map((call) => call.to)).toEqual([
      MANAGER,
      OTHER_MANAGER,
      OTHER_MANAGER,
      HEATHER,
      NATE,
      MANAGER,
      OTHER_MANAGER,
      HEATHER,
      NATE,
    ]);
    expect(h.texts.map((text) => text.to)).toEqual([
      MANAGER,
      OTHER_MANAGER,
      HEATHER,
      NATE,
      MANAGER,
      OTHER_MANAGER,
      HEATHER,
      NATE,
    ]);
    expect(h.texts[0].message).toMatch(
      /^URGENT, The 1850 Hotel: Guest locked out/,
    );
    expect(h.texts[1].message).toMatch(
      /^URGENT, The 1850 Hotel: The manager on duty didn't answer\. /,
    );
    expect(h.texts[4].message).toMatch(/^STILL NOT CONFIRMED/);
    expect(h.texts[0].message).toContain('(828) 301-5780');
    expect(h.calls[0].twiml).toContain(
      'This is an urgent call from the AI assistant at The 1850 Hotel.',
    );
    expect(h.calls[1].twiml).toContain(
      "I'm calling on behalf of The 1850 Hotel. The manager on duty didn't answer.",
    );
    expect(h.calls[0].twiml).toContain(
      `/webhook/urgent-alert/${[...h.alerts.rows.keys()][0]}/ack?token=`,
    );

    const alert = [...h.alerts.rows.values()][0];
    expect(alert.status).toBe(UrgentAlertStatus.STOPPED);
    expect(
      alert.attempts.every((attempt) => !attempt.phone_last4.includes('+')),
    ).toBe(true);
    expect(h.notes.map((note) => note.replyTo)).toEqual(['160', '160', '160']);
    expect(h.notes[0].text).toContain(
      'manager on duty (…0101): no answer; manager on duty at The Windmoor Hotel (…0102) 2 times: no answer; Heather Hunter (…0103): no answer; Nate Winkler (…0104): no answer',
    );
    expect(h.notes[0].text).toContain('Texted 4 people the details.');
    expect(h.notes[1].text).toMatch(/No more calls: the alert ends at/);
    expect(h.notes[2].text).toMatch(/^⚠️ Nobody pressed 1/);
  });

  it('calls a person once a round, even when they cover two roles', async () => {
    const h = harness(configurationWith({ ...CHAIN, max_minutes: 5 }));
    h.setOtherConfiguration(otherHotelConfiguration(MANAGER));
    await h.service.start(hotel, configurationWith(CHAIN), REQUEST);
    await settle(h);
    expect(h.calls.map((call) => call.to)).toEqual([MANAGER, HEATHER, NATE]);
    expect(h.texts.map((text) => text.to)).toEqual([MANAGER, HEATHER, NATE]);
  });

  it("never dials the hotel's own number, even when it's the manager rule", async () => {
    const configuration = configurationWith(
      { ...ON, max_minutes: 5 },
      { default_phone_number: `+${AI_NUMBER}` },
    );
    const h = harness(configuration);
    await h.service.start(hotel, configuration, REQUEST);
    await settle(h);
    expect(h.calls.map((call) => call.to)).toEqual([HEATHER]);
    expect(h.texts.map((text) => text.to)).toEqual([HEATHER]);
    // The skipped manager is not reported as called.
    expect(h.notes[0].text).toMatch(
      /^📞 Urgent alert: called Heather Hunter \(…0103\): no answer\./,
    );
  });

  it("calls the other area's manager when the local manager got no call this round", async () => {
    const urgent = { ...CHAIN, manager_attempts: 1, max_minutes: 5 };
    const h = harness(configurationWith(urgent));
    h.setOtherConfiguration(otherHotelConfiguration(MANAGER));
    await h.service.start(hotel, configurationWith(urgent), REQUEST);
    await settle(h);
    // The transfer was the manager's one call; the other area's step reaches them again.
    expect(h.calls.map((call) => call.to)).toEqual([MANAGER, HEATHER, NATE]);
  });

  it('places no call when someone confirms while its text is going out', async () => {
    const h = harness(configurationWith(ON));
    h.onText(() => {
      const row = [...h.alerts.rows.values()][0];
      row.status = UrgentAlertStatus.ACKNOWLEDGED;
    });
    await h.service.start(hotel, configurationWith(ON), REQUEST);
    await settle(h);
    expect(h.texts.map((text) => text.to)).toEqual([MANAGER]);
    expect(h.calls).toHaveLength(0);
  });

  it('stops as soon as someone marks the handoff in progress in the channel', async () => {
    const h = harness(configurationWith(CHAIN));
    h.onCall((_to, index) => {
      if (index === 0) {
        h.escalations.get(ESCALATION_ID)!.status = EscalationStatus.IN_PROGRESS;
      }
      return 'completed';
    });
    await h.service.start(hotel, configurationWith(CHAIN), REQUEST);
    await settle(h);
    expect(h.calls.map((call) => call.to)).toEqual([MANAGER]);
    expect(h.texts.map((text) => text.to)).toEqual([MANAGER]);
    const alert = [...h.alerts.rows.values()][0];
    expect(alert.status).toBe(UrgentAlertStatus.ACKNOWLEDGED);
    expect(alert.acknowledged_by).toBe('alerts channel');
  });

  it('places no new call once the hotel switches it off', async () => {
    const h = harness(configurationWith(CHAIN));
    h.onCall(() => {
      h.setConfiguration(configurationWith({ enabled: false }));
      return 'no-answer';
    });
    await h.service.start(hotel, configurationWith(CHAIN), REQUEST);
    await settle(h);
    expect(h.calls).toHaveLength(1);
    expect([...h.alerts.rows.values()][0].status).toBe(
      UrgentAlertStatus.STOPPED,
    );
  });

  it('places no new call after the time limit, even in the middle of a round', async () => {
    const h = harness(configurationWith({ ...CHAIN, max_minutes: 10 }));
    h.onCall(() => {
      h.clock.now = new Date(h.clock.now.getTime() + 11 * 60000);
      return 'no-answer';
    });
    await h.service.start(hotel, configurationWith(CHAIN), REQUEST);
    await settle(h);
    expect(h.calls).toHaveLength(1);
    expect(h.notes.map((note) => note.text)).toEqual([
      expect.stringMatching(
        /^⚠️ Nobody pressed 1 or marked this in progress in 10 minutes/,
      ),
    ]);
  });

  it('keeps calling when a text fails, and keeps the error out of the log', async () => {
    const h = harness(configurationWith({ ...ON, max_minutes: 5 }));
    h.onText(() => {
      throw new Error('Invalid payload: {"twilioAuthToken":"secret-token"}');
    });
    await h.service.start(hotel, configurationWith(ON), REQUEST);
    await settle(h);
    expect(h.calls.map((call) => call.to)).toEqual([MANAGER, HEATHER]);
    const alert = [...h.alerts.rows.values()][0];
    expect(alert.attempts.filter((attempt) => attempt.kind === 'sms')).toEqual([
      expect.objectContaining({ who: 'manager on duty', outcome: 'failed' }),
      expect.objectContaining({ who: 'Heather Hunter', outcome: 'failed' }),
    ]);
    expect(JSON.stringify(alert.attempts)).not.toContain('secret-token');
    expect(
      JSON.stringify([
        (logger.warn as jest.Mock).mock.calls,
        (logger.error as jest.Mock).mock.calls,
        (logger.info as jest.Mock).mock.calls,
      ]),
    ).not.toContain('secret-token');
  });

  it("does not save progress over another task's", async () => {
    const h = harness(configurationWith({ ...ON, max_minutes: 5 }));
    h.onCall(() => {
      const row = [...h.alerts.rows.values()][0];
      row.lease_owner = 'another-task';
      return 'no-answer';
    });
    await h.service.start(hotel, configurationWith(ON), REQUEST);
    await settle(h);
    // The first call happened; the task saw it no longer held the alert and stopped.
    expect(h.calls).toHaveLength(1);
    expect([...h.alerts.rows.values()][0].step).toBe(0);
  });
});

describe('UrgentAlertService.acknowledge', () => {
  it('stops the alert when the backup presses 1', async () => {
    const h = harness(configurationWith(ON));
    let alertId = '';
    let answer: string | null = null;
    h.onCall((to) => {
      if (to === HEATHER) {
        void h.service
          .acknowledge(alertId, ackToken(SECRET, alertId), '1', HEATHER)
          .then((twiml) => {
            answer = twiml;
          });
      }
      return to === HEATHER ? 'completed' : 'no-answer';
    });
    const started = await h.service.start(
      hotel,
      configurationWith(ON),
      REQUEST,
    );
    alertId = (started as { alert_id: string }).alert_id;
    await settle(h);

    expect(h.calls.map((call) => call.to)).toEqual([MANAGER, HEATHER]);
    expect(h.texts.map((text) => text.to)).toEqual([MANAGER, HEATHER]);
    const alert = h.alerts.rows.get(alertId)!;
    expect(alert.status).toBe(UrgentAlertStatus.ACKNOWLEDGED);
    expect(alert.acknowledged_by).toBe('Heather Hunter');
    expect(h.escalations.get(ESCALATION_ID)!.status).toBe(
      EscalationStatus.IN_PROGRESS,
    );
    expect(h.edits[0]).toMatch(
      /^🟡 In progress: Heather Hunter confirmed by phone/,
    );
    expect(
      h.notes.some((note) =>
        note.text.startsWith('✅ Heather Hunter pressed 1'),
      ),
    ).toBe(true);
    expect(answer).toContain("you're confirmed");
    expect(answer).toContain('8 2 8, 3 0 1, 5 7 8 0');
  });

  it("names the other area's manager when they press 1", async () => {
    const h = harness(configurationWith(CHAIN));
    let alertId = '';
    h.onCall((to) => {
      if (to === OTHER_MANAGER) {
        void h.service.acknowledge(
          alertId,
          ackToken(SECRET, alertId),
          '1',
          OTHER_MANAGER,
        );
      }
      return 'no-answer';
    });
    const started = await h.service.start(
      hotel,
      configurationWith(CHAIN),
      REQUEST,
    );
    alertId = (started as { alert_id: string }).alert_id;
    await settle(h);
    expect(h.calls.map((call) => call.to)).not.toContain(HEATHER);
    expect(h.alerts.rows.get(alertId)!.acknowledged_by).toBe(
      'The manager on duty at The Windmoor Hotel (…0102)',
    );
  });

  it('does not confirm an alert that had already ended unconfirmed', async () => {
    const h = harness(configurationWith({ ...ON, max_minutes: 5 }));
    const started = await h.service.start(
      hotel,
      configurationWith(ON),
      REQUEST,
    );
    const alertId = (started as { alert_id: string }).alert_id;
    await settle(h);
    expect(h.alerts.rows.get(alertId)!.status).toBe(UrgentAlertStatus.STOPPED);
    const twiml = await h.service.acknowledge(
      alertId,
      ackToken(SECRET, alertId),
      '1',
      MANAGER,
    );
    expect(twiml).toContain('This alert has already ended.');
    expect(twiml).not.toContain("you're confirmed");
  });

  it('refuses a link Daisy did not make', async () => {
    const h = harness(configurationWith({ ...ON, max_minutes: 5 }));
    const started = await h.service.start(
      hotel,
      configurationWith(ON),
      REQUEST,
    );
    const alertId = (started as { alert_id: string }).alert_id;
    expect(
      await h.service.acknowledge(alertId, 'guess', '1', MANAGER),
    ).toBeNull();
    expect(
      await h.service.acknowledge(
        alertId,
        ackToken('other', alertId),
        '1',
        MANAGER,
      ),
    ).toBeNull();
    await settle(h);
  });

  it('asks again for a key other than 1', async () => {
    const h = harness(configurationWith({ ...ON, max_minutes: 5 }));
    h.onCall(() => 'no-answer');
    const started = await h.service.start(
      hotel,
      configurationWith(ON),
      REQUEST,
    );
    const alertId = (started as { alert_id: string }).alert_id;
    const twiml = await h.service.acknowledge(
      alertId,
      ackToken(SECRET, alertId),
      '7',
      MANAGER,
    );
    expect(twiml).toContain('To confirm you will take care of it, press 1.');
    await settle(h);
  });
});

describe('UrgentAlertService.resumeDue', () => {
  it('picks up an alert whose task stopped', async () => {
    const h = harness(configurationWith({ ...ON, max_minutes: 5 }));
    const now = h.clock.now;
    await h.alerts.create({
      id: '66666666-6666-4666-8666-666666666666',
      hotel_id: HOTEL_ID,
      session_id: SESSION_ID,
      escalation_id: ESCALATION_ID,
      status: UrgentAlertStatus.ACTIVE,
      summary: 'Guest locked out.',
      guest_name: null,
      room: null,
      callback_number: GUEST,
      transfer_attempted: false,
      round: 1,
      step: 2,
      next_run_at: now,
      lease_until: new Date(now.getTime() - 1000),
      lease_owner: 'a-task-that-died',
      acknowledged_at: null,
      acknowledged_by: null,
      attempts: [],
      created_at: now,
      updated_at: now,
    });
    expect(await h.service.resumeDue()).toBe(1);
    await settle(h);
    // It goes on from step 2: Heather, with her text.
    expect(h.calls.map((call) => call.to)).toEqual([HEATHER]);
    expect(h.texts.map((text) => text.to)).toEqual([HEATHER]);
  });
});

describe('UrgentAlertService.resumeDue, handoff not linked yet', () => {
  it('finds the handoff of an alert whose task stopped before linking it, and ends if staff closed it', async () => {
    const h = harness(configurationWith({ ...ON, max_minutes: 30 }), [
      escalationRow({ status: EscalationStatus.DONE }),
    ]);
    const now = h.clock.now;
    await h.alerts.create({
      id: '77777777-7777-4777-8777-777777777777',
      hotel_id: HOTEL_ID,
      session_id: SESSION_ID,
      escalation_id: null,
      status: UrgentAlertStatus.ACTIVE,
      summary: 'Guest locked out.',
      guest_name: null,
      room: null,
      callback_number: GUEST,
      transfer_attempted: true,
      round: 1,
      step: 0,
      next_run_at: now,
      lease_until: new Date(now.getTime() - 1000),
      lease_owner: 'a-task-that-died',
      acknowledged_at: null,
      acknowledged_by: null,
      attempts: [],
      created_at: now,
      updated_at: now,
    });
    expect(await h.service.resumeDue()).toBe(1);
    await settle(h);
    const alert = h.alerts.rows.get('77777777-7777-4777-8777-777777777777')!;
    expect(alert.escalation_id).toBe(ESCALATION_ID);
    expect(alert.status).toBe(UrgentAlertStatus.ACKNOWLEDGED);
    expect(h.calls).toHaveLength(0);
  });
});

describe('roundNote', () => {
  it('sums up the calls and texts of a round', () => {
    expect(
      roundNote(
        [
          {
            at: '',
            round: 1,
            kind: 'call',
            who: 'manager on duty',
            phone_last4: '3593',
            outcome: 'completed',
          },
          {
            at: '',
            round: 1,
            kind: 'call',
            who: 'manager on duty',
            phone_last4: '3593',
            outcome: 'no-answer',
          },
          {
            at: '',
            round: 1,
            kind: 'call',
            who: 'Heather',
            phone_last4: '3755',
            outcome: 'no-answer',
          },
          {
            at: '',
            round: 1,
            kind: 'sms',
            who: 'backup',
            phone_last4: '3755',
            outcome: 'sent',
          },
        ],
        '1:35 AM',
      ),
    ).toBe(
      '📞 Urgent alert: called manager on duty (…3593) 2 times: answered or voicemail, no answer; Heather (…3755): no answer. Nobody pressed 1. Texted 1 person the details. Calling again at 1:35 AM unless someone presses 1 or marks this in progress.',
    );
  });
});
