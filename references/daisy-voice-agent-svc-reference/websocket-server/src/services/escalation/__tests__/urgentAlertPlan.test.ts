/* global describe, expect, it */
import {
  displayNumber,
  roundSteps,
  spokenNumber,
  URGENT_ALERT_SUMMARY_MAX,
  urgentAlertCallTwiml,
  urgentAlertSettings,
  urgentAlertSmsText,
  urgentAlertSummary,
} from '@/services/escalation/urgentAlertPlan';

const HEATHER = { name: 'Heather Hunter', phone_number: '+15555550103' };
const DETAILS = {
  hotelName: 'The 1850 Hotel',
  summary: 'Guest locked out at the building entrance.',
  guestName: 'Toby Cole',
  room: '308',
  callbackNumber: '+18283015780',
};

const OTHER_AREA_HOTEL = '22222222-2222-4222-8222-222222222222';
const NATE = { name: 'Nate Winkler', phone_number: '+15555550104' };

describe('urgentAlertSettings', () => {
  it('fills in the defaults', () => {
    expect(urgentAlertSettings({ enabled: true })).toEqual({
      managerAttempts: 2,
      retryMinutes: 10,
      maxMinutes: 120,
      otherAreaHotelId: null,
      backups: [],
    });
  });
});

describe('roundSteps', () => {
  const settings = urgentAlertSettings({
    enabled: true,
    other_area_hotel_id: OTHER_AREA_HOTEL,
    backup_contacts: [HEATHER, NATE],
  });

  it('calls each manager twice, then each backup, texting each person with their first call', () => {
    expect(roundSteps(1, settings, false)).toEqual([
      { target: 'manager', text: true },
      { target: 'manager', text: false },
      { target: 'other_area', text: true },
      { target: 'other_area', text: false },
      { target: 'backup', contact: HEATHER, text: true },
      { target: 'backup', contact: NATE, text: true },
    ]);
  });

  it("counts the agent's unanswered transfer as the manager's first call", () => {
    expect(roundSteps(1, settings, true).slice(0, 2)).toEqual([
      { target: 'manager', text: true },
      { target: 'other_area', text: true },
    ]);
  });

  it('calls everyone once a round after the first', () => {
    expect(roundSteps(2, settings, true)).toEqual([
      { target: 'manager', text: true },
      { target: 'other_area', text: true },
      { target: 'backup', contact: HEATHER, text: true },
      { target: 'backup', contact: NATE, text: true },
    ]);
  });

  it('skips the other area when the hotel names none', () => {
    expect(
      roundSteps(
        1,
        urgentAlertSettings({ enabled: true, backup_contacts: [HEATHER] }),
        false,
      ),
    ).toEqual([
      { target: 'manager', text: true },
      { target: 'manager', text: false },
      { target: 'backup', contact: HEATHER, text: true },
    ]);
  });
});

describe('numbers', () => {
  it('reads a US number digit by digit in groups', () => {
    expect(spokenNumber('+18283015780')).toBe('8 2 8, 3 0 1, 5 7 8 0');
    expect(spokenNumber('8283015780')).toBe('8 2 8, 3 0 1, 5 7 8 0');
  });

  it('writes a US number the usual way and leaves others alone', () => {
    expect(displayNumber('+18283015780')).toBe('(828) 301-5780');
    expect(displayNumber('+6499427092')).toBe('+6499427092');
  });
});

describe('urgentAlertSummary', () => {
  it('collapses spaces and cuts a long report', () => {
    expect(urgentAlertSummary('  locked   out\n at the door ')).toBe(
      'locked out at the door',
    );
    expect(urgentAlertSummary('x'.repeat(400))).toHaveLength(
      URGENT_ALERT_SUMMARY_MAX + 1,
    );
  });
});

describe('urgentAlertCallTwiml', () => {
  const ackUrl =
    'https://daisy.example/webhook/urgent-alert/a1/ack?token=t&x=1';

  it('asks for 1 and posts it to the ack link', () => {
    const twiml = urgentAlertCallTwiml(DETAILS, ackUrl, false);
    expect(twiml).toContain('<Gather input="dtmf" numDigits="1"');
    expect(twiml).toContain(
      'action="https://daisy.example/webhook/urgent-alert/a1/ack?token=t&amp;x=1"',
    );
    expect(twiml).toContain('Press 1 if you will take care of it.');
    expect(twiml).toContain('Call them back at 8 2 8, 3 0 1, 5 7 8 0.');
    expect(twiml).toContain('Guest: Toby Cole, room 308.');
  });

  it('escapes what the agent wrote', () => {
    const twiml = urgentAlertCallTwiml(
      { ...DETAILS, summary: 'Door <stuck> & "jammed"' },
      ackUrl,
      false,
    );
    expect(twiml).toContain('Door &lt;stuck&gt; &amp; &quot;jammed&quot;');
    expect(twiml).not.toContain('<stuck>');
  });

  it("tells the other managers and the backups that the manager on duty didn't answer", () => {
    expect(urgentAlertCallTwiml(DETAILS, ackUrl, true)).toContain(
      "I'm calling on behalf of The 1850 Hotel. The manager on duty didn't answer. Guest locked out at the building entrance.",
    );
    expect(urgentAlertCallTwiml(DETAILS, ackUrl, false)).toContain(
      'This is an urgent call from the AI assistant at The 1850 Hotel.',
    );
  });

  it('only reads the alert without an ack link', () => {
    const twiml = urgentAlertCallTwiml(DETAILS, null, false);
    expect(twiml).not.toContain('<Gather');
    expect(twiml).not.toContain('Press 1');
  });
});

describe('urgentAlertSmsText', () => {
  it('gives the report, the guest, the callback number and how to stop', () => {
    expect(urgentAlertSmsText(DETAILS, 1, true, false)).toBe(
      'URGENT, The 1850 Hotel: Guest locked out at the building entrance. Guest: Toby Cole, room 308. Call them back: (828) 301-5780. To stop these alerts, press 1 on our call, or mark it in progress or done in the alerts channel.',
    );
  });

  it("tells the others that the manager on duty didn't answer", () => {
    expect(urgentAlertSmsText(DETAILS, 1, true, true)).toMatch(
      /^URGENT, The 1850 Hotel: The manager on duty didn't answer\. Guest locked out/,
    );
  });

  it('says it is still open after the first round', () => {
    expect(urgentAlertSmsText(DETAILS, 2, false, false)).toMatch(
      /^STILL NOT CONFIRMED, The 1850 Hotel: .* mark it in progress or done in the alerts channel\.$/,
    );
  });
});
