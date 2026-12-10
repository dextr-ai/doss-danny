import { checkDate, nowIn, VenueNow } from '../dateCheck';
import { parseSheetCalendar, SheetCell, VenueCalendar } from '../sheetCalendar';
import { hendersonSheet } from './hendersonSheet';

/** Monday, November 9th 2026, 10 AM at the venue. */
const MONDAY_MORNING: VenueNow = { date: '2026-11-09', time: '10:00' };

function henderson(...extraBlocked: SheetCell[][]): VenueCalendar {
  const tabs = hendersonSheet();
  tabs.Blocked.push(...extraBlocked);
  const result = parseSheetCalendar(tabs);
  if (!result.ok) throw new Error(result.problems.join('; '));
  return result.calendar;
}

describe('checkDate', () => {
  it('blocks a weekday the venue never opens, with the exact sentence and the only dates to offer', () => {
    const result = checkDate(
      henderson(),
      { date: '2026-11-10' },
      MONDAY_MORNING,
    );

    expect(result).toMatchObject({
      status: 'BLOCKED',
      date: '2026-11-10',
      spoken_date: 'Tuesday, November 10th',
      reason: "Harvey's is closed on Mondays, Tuesdays and Wednesdays",
      next_open_dates: [
        {
          date: '2026-11-12',
          spoken: 'Thursday, November 12th',
          hours: 'dinner 5 PM to 8 PM',
        },
        {
          date: '2026-11-13',
          spoken: 'Friday, November 13th',
          hours: 'dinner 5 PM to 8 PM',
        },
        {
          date: '2026-11-14',
          spoken: 'Saturday, November 14th',
          hours: 'dinner 5 PM to 8 PM',
        },
      ],
      next_open_same_weekday: [],
      say_to_guest:
        "I'm sorry, we can't take a reservation on Tuesday, November 10th, because Harvey's is closed on Mondays, Tuesdays and Wednesdays. " +
        "The next days we're open are Thursday, November 12th (dinner 5 PM to 8 PM), Friday, November 13th (dinner 5 PM to 8 PM) and Saturday, November 14th (dinner 5 PM to 8 PM).",
    });
  });

  it('blocks a sheet date with its reason and notes, and explains closures skipped before the next open day', () => {
    const cal = henderson(
      [
        '2026-11-12',
        '2026-11-13',
        '',
        '',
        'we have a private wedding',
        'Bar stays open',
      ],
      ['2026-11-14', '', '', '', 'the kitchen is being repaired.', ''],
    );

    const result = checkDate(
      cal,
      { date: '2026-11-12', time: '18:00', day_of_week_said: 'Thursday' },
      MONDAY_MORNING,
    );

    expect(result).toMatchObject({
      status: 'BLOCKED',
      time: '18:00',
      reason: 'we have a private wedding',
      notes: 'Bar stays open',
      next_open_dates: [
        { date: '2026-11-15', hours: 'brunch 10 AM to 1 PM' },
        { date: '2026-11-19' },
        { date: '2026-11-20' },
      ],
      next_open_same_weekday: [
        { date: '2026-11-19' },
        { date: '2026-11-26', hours: 'Thanksgiving lunch 12 PM to 4 PM' },
      ],
    });
    expect(result.say_to_guest).toBe(
      "I'm sorry, we can't take a reservation on Thursday, November 12th at 6 PM, because we have a private wedding. " +
        "We're also closed on Saturday, November 14th, because the kitchen is being repaired. " +
        "The next days we're open are Sunday, November 15th (brunch 10 AM to 1 PM), Thursday, November 19th (dinner 5 PM to 8 PM) and Friday, November 20th (dinner 5 PM to 8 PM). " +
        "If you'd prefer a Thursday, the next open Thursdays are Thursday, November 19th and Thursday, November 26th.",
    );
  });

  it('catches a weekday the guest said that the date does not fall on (the Halloween miss)', () => {
    const result = checkDate(
      henderson(),
      { date: '2026-11-13', day_of_week_said: 'Saturday' },
      MONDAY_MORNING,
    );

    expect(result.status).toBe('DAY_DATE_MISMATCH');
    expect(result.instruction).toContain(
      'The guest said Saturday, but 2026-11-13 is Friday, November 13th',
    );
  });

  it('answers open, outside hours and past for a time on an open day', () => {
    const cal = henderson();
    const thursdayEvening: VenueNow = { date: '2026-11-12', time: '18:30' };

    expect(
      checkDate(cal, { date: '2026-11-13', time: '19:00' }, MONDAY_MORNING),
    ).toMatchObject({
      status: 'OPEN',
      spoken_date: 'Friday, November 13th',
      spoken_time: '7 PM',
      hours: 'dinner 5 PM to 8 PM',
    });
    expect(
      checkDate(cal, { date: '2026-11-13', time: '21:00' }, MONDAY_MORNING)
        .status,
    ).toBe('OUTSIDE_HOURS');
    expect(
      checkDate(cal, { date: '2026-11-12', time: '18:00' }, thursdayEvening)
        .status,
    ).toBe('TIME_IN_PAST');
    expect(checkDate(cal, { date: '2026-11-07' }, MONDAY_MORNING).status).toBe(
      'DATE_IN_PAST',
    );
  });

  it("blocks today once today's last service has ended", () => {
    const result = checkDate(
      henderson(),
      { date: '2026-11-12' },
      { date: '2026-11-12', time: '20:30' },
    );

    expect(result).toMatchObject({
      status: 'BLOCKED',
      reason: "Harvey's has finished for today (it's 8:30 PM now)",
      next_open_dates: [
        { date: '2026-11-13' },
        { date: '2026-11-14' },
        { date: '2026-11-15' },
      ],
    });
  });

  it('uses special hours instead of the weekly hours on that date', () => {
    const cal = henderson();

    expect(
      checkDate(cal, { date: '2026-11-26', time: '12:30' }, MONDAY_MORNING),
    ).toMatchObject({
      status: 'OPEN',
      hours: 'Thanksgiving lunch 12 PM to 4 PM',
      notes: 'Set menu, max 4 guests per table',
    });
    expect(
      checkDate(cal, { date: '2026-11-26', time: '18:00' }, MONDAY_MORNING)
        .status,
    ).toBe('OUTSIDE_HOURS');
  });

  it('gives the hours for a date-only check and says the time still needs checking', () => {
    const result = checkDate(
      henderson(),
      { date: '2026-11-26' },
      MONDAY_MORNING,
    );

    expect(result).toMatchObject({
      status: 'OPEN',
      hours: 'Thanksgiving lunch 12 PM to 4 PM',
    });
    expect(result.instruction).toContain(
      'once the guest picks a time, call this tool again with that time',
    );
  });

  it('blocks only the blocked part of a day', () => {
    const cal = henderson([
      '2026-11-13',
      '',
      '17:00',
      '19:00',
      'a rehearsal dinner has the room',
      'Bar seating still available',
    ]);

    expect(
      checkDate(cal, { date: '2026-11-13' }, MONDAY_MORNING),
    ).toMatchObject({
      status: 'OPEN',
      blocked_times: [
        {
          from: '17:00',
          to: '19:00',
          spoken: '5 PM to 7 PM',
          reason: 'a rehearsal dinner has the room',
          notes: 'Bar seating still available',
        },
      ],
    });
    expect(
      checkDate(cal, { date: '2026-11-13', time: '18:00' }, MONDAY_MORNING),
    ).toMatchObject({
      status: 'BLOCKED',
      reason: 'a rehearsal dinner has the room',
      notes: 'Bar seating still available',
      say_to_guest:
        "I'm sorry, we can't take a reservation on Friday, November 13th between 5 PM and 7 PM, because a rehearsal dinner has the room. " +
        'We can still take reservations that day for dinner 7 PM to 8 PM.',
    });
    expect(
      checkDate(cal, { date: '2026-11-13', time: '19:00' }, MONDAY_MORNING)
        .status,
    ).toBe('OPEN');

    const middle = henderson([
      '2026-11-14',
      '',
      '18:00',
      '19:00',
      'a band is setting up',
      '',
    ]);
    expect(
      checkDate(middle, { date: '2026-11-14', time: '18:30' }, MONDAY_MORNING)
        .say_to_guest,
    ).toContain(
      'We can still take reservations that day for dinner 5 PM until 6 PM and dinner 7 PM to 8 PM.',
    );
  });

  it('asks again for a date or time that is not real', () => {
    const cal = henderson();
    expect(checkDate(cal, { date: '2026-02-30' }, MONDAY_MORNING).status).toBe(
      'INVALID_DATE',
    );
    expect(
      checkDate(cal, { date: '2026-11-13', time: '7pm' }, MONDAY_MORNING)
        .status,
    ).toBe('INVALID_TIME');
  });
});

describe('checkDate edge cases', () => {
  it('says a past time today has passed, even when that sitting is over', () => {
    const sundayAfternoon: VenueNow = { date: '2026-11-15', time: '15:00' };
    expect(
      checkDate(
        henderson(),
        { date: '2026-11-15', time: '11:00' },
        sundayAfternoon,
      ),
    ).toMatchObject({
      status: 'TIME_IN_PAST',
      instruction: expect.stringContaining('Ask the guest for another date'),
    });
  });

  it('names a single bookable minute left before closing as "at", not "8 PM to 8 PM"', () => {
    const cal = henderson([
      '2026-11-13',
      '',
      '17:00',
      '20:00',
      'a private party',
      '',
    ]);
    expect(
      checkDate(cal, { date: '2026-11-13', time: '18:00' }, MONDAY_MORNING)
        .say_to_guest,
    ).toContain('We can still take reservations that day for dinner at 8 PM.');
  });

  it('reads the weekday an agent sends as "Sat" or "saturday."', () => {
    for (const said of ['Sat', 'saturday.', ' SATURDAY ']) {
      expect(
        checkDate(
          henderson(),
          { date: '2026-11-13', day_of_week_said: said },
          MONDAY_MORNING,
        ).status,
      ).toBe('DAY_DATE_MISMATCH');
    }
  });
});

describe('nowIn', () => {
  it("gives the venue's own date and time across daylight saving and midnight", () => {
    // 1:30 AM EST, half an hour after clocks fell back on Nov 1st 2026.
    expect(nowIn('America/New_York', new Date('2026-11-01T06:30:00Z'))).toEqual(
      {
        date: '2026-11-01',
        time: '01:30',
      },
    );
    // Still Nov 9th in New York while it's already Nov 10th in UTC.
    expect(nowIn('America/New_York', new Date('2026-11-10T03:00:00Z'))).toEqual(
      {
        date: '2026-11-09',
        time: '22:00',
      },
    );
  });
});
