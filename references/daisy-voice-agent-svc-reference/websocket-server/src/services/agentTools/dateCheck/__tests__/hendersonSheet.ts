import { SheetTabs } from '../sheetCalendar';

/** Harvey's at The Henderson as a fresh, editable copy of its availability sheet. */
export function hendersonSheet(): SheetTabs {
  return {
    Settings: [
      ['key', 'value'],
      ['venue_name', "Harvey's"],
      ['timezone', 'America/New_York'],
    ],
    Hours: [
      ['day', 'service', 'open', 'close'],
      ['thursday', 'dinner', '17:00', '20:00'],
      ['friday', 'dinner', '17:00', '20:00'],
      ['saturday', 'dinner', '17:00', '20:00'],
      ['sunday', 'brunch', '10:00', '13:00'],
    ],
    Blocked: [
      ['from_date', 'to_date', 'from_time', 'to_time', 'reason', 'notes'],
      [
        '2026-11-05',
        '2026-11-08',
        '',
        '',
        "Harvey's is closed for private parties and events from Thursday, November 5th through Sunday, November 8th",
        'Rooms are still open',
      ],
    ],
    'Special Hours': [
      ['date', 'service', 'open', 'close', 'notes'],
      [
        '2026-11-26',
        'Thanksgiving lunch',
        '12:00',
        '16:00',
        'Set menu, max 4 guests per table',
      ],
    ],
  };
}
