import { parseSheetCalendar, SheetTabs } from '../sheetCalendar';
import { hendersonSheet } from './hendersonSheet';

function problemsOf(tabs: SheetTabs): string[] {
  const result = parseSheetCalendar(tabs);
  if (result.ok) throw new Error('expected the sheet to be rejected');
  return result.problems;
}

describe('parseSheetCalendar', () => {
  it('reads a hand-edited sheet: any header case/order, serial and US dates, AM/PM times, blank rows', () => {
    const result = parseSheetCalendar({
      ' settings ': [
        ['Key', 'Value'],
        ['Venue Name', "Harvey's"],
        ['TimeZone', 'America/New_York'],
      ],
      HOURS: [
        ['Close', 'Open', 'Service', 'Day'],
        ['8:00 PM', '5 pm', 'dinner', 'Thursday'],
        [],
        [0.5416666666666666, 0.4166666666666667, 'brunch', 'sun'],
      ],
      Blocked: [
        ['From Date', 'To Date', 'From Time', 'To Time', 'Reason', 'Notes'],
        [46331, '', '', '', 'we are closed for a private event', ''],
        [
          '11/27/2026',
          '2026-11-28',
          '17:00',
          '19:00',
          'a wedding has the room',
          'after 7 is fine',
        ],
      ],
      'Special-Hours': [
        ['date', 'service', 'open', 'close', 'notes'],
        [
          '2026-11-26',
          'Thanksgiving',
          '12:00',
          '16:00',
          'set menu, max 4 guests',
        ],
      ],
    });

    expect(result).toEqual({
      ok: true,
      calendar: {
        venueName: "Harvey's",
        timezone: 'America/New_York',
        weeklyHours: {
          sunday: [{ service: 'brunch', open: '10:00', close: '13:00' }],
          monday: [],
          tuesday: [],
          wednesday: [],
          thursday: [{ service: 'dinner', open: '17:00', close: '20:00' }],
          friday: [],
          saturday: [],
        },
        blocked: [
          {
            from: '2026-11-05',
            to: '2026-11-05',
            reason: 'we are closed for a private event',
            notes: '',
          },
          {
            from: '2026-11-27',
            to: '2026-11-28',
            fromTime: '17:00',
            toTime: '19:00',
            reason: 'a wedding has the room',
            notes: 'after 7 is fine',
          },
        ],
        specialDays: {
          '2026-11-26': {
            services: [
              { service: 'Thanksgiving', open: '12:00', close: '16:00' },
            ],
            notes: ['set menu, max 4 guests'],
          },
        },
      },
    });
  });

  it('rejects the whole sheet and names every bad row, so a broken block never reopens a date', () => {
    const tabs = hendersonSheet();
    tabs.Settings = [['timezone', 'New York']];
    tabs.Hours.push(['Funday', 'dinner', '17:00', '16:00']);
    tabs.Blocked.push(
      ['2026-12-10', '2026-12-01', '', '', 'reversed', ''],
      ['31/12/2026', '', '18:00', '', '', ''],
      [2026, '', '', '', 'a year typed as a number', ''],
      // Seen on a real sheet: the next row was typed onto the end of this one.
      [
        '11/14/2026',
        '',
        '',
        '',
        'kitchen repairs',
        46346,
        '',
        0.708,
        0.79,
        'rehearsal dinner',
      ],
    );

    expect(problemsOf(tabs)).toEqual([
      'Settings: venue_name is missing',
      'Settings: timezone "New York" is not a valid time zone (use e.g. America/New_York)',
      'Hours row 6: day "Funday" is not a weekday',
      'Hours row 6: open must be before close',
      'Blocked row 6: column H has a value but no header (is the row shifted?)',
      'Blocked row 3: to_date is before from_date',
      'Blocked row 4: from_date "31/12/2026" is not a date',
      'Blocked row 4: fill both from_time and to_time, or leave both empty for the whole day',
      'Blocked row 4: reason is empty',
      'Blocked row 5: from_date "2026" is not a date',
    ]);
  });

  it('names missing tabs and missing columns', () => {
    expect(problemsOf({ Settings: [], Hours: [] })).toEqual([
      'the sheet has no "Blocked" tab',
    ]);

    const tabs = hendersonSheet();
    tabs.Blocked = [
      ['from_date', 'notes'],
      ['2026-12-01', 'x'],
    ];
    expect(problemsOf(tabs)).toEqual(['Blocked: missing column(s) reason']);

    // A misspelled time column must not quietly turn a part-day block into a whole-day one.
    tabs.Blocked = [
      ['from_date', 'start_time', 'end_time', 'reason'],
      ['2026-12-01', '20:00', '21:00', 'private event'],
    ];
    expect(problemsOf(tabs)).toEqual([
      'Blocked: unknown column(s) start_time, end_time (expected from_date, reason, to_date, from_time, to_time, notes)',
    ]);
  });
});
