/**
 * Turns the rows of a property's availability sheet into a calendar.
 *
 * Sheet layout (tab names and column headers are matched case-insensitively,
 * column order doesn't matter, blank rows are skipped):
 *   Settings       key | value             rows: venue_name, timezone (IANA, e.g. America/New_York)
 *   Hours          day | service | open | close        a weekday with no row is closed
 *   Blocked        from_date | to_date | from_time | to_time | reason | notes
 *                  empty from_time and to_time = the whole day; to_date empty = same as from_date
 *   Special Hours  date | service | open | close | notes   (optional tab) replaces Hours for that date
 *
 * People edit the sheet by hand, so dates may arrive as YYYY-MM-DD, M/D/YYYY or
 * a Sheets date serial, and times as HH:MM, "5:30 PM" or a day fraction.
 * Any bad row makes the whole sheet unusable: a skipped Blocked row would
 * silently reopen a closed date.
 */

export const WEEKDAYS = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export type SheetCell = string | number | boolean | null | undefined;
/** Rows of each tab, keyed by the tab's title as it appears in the sheet. */
export type SheetTabs = Record<string, SheetCell[][]>;

export interface ServiceHours {
  /** What the venue calls this sitting, e.g. "dinner". */
  service: string;
  /** HH:MM, venue time. */
  open: string;
  /** HH:MM, venue time. The last time a booking can be made for. */
  close: string;
}

export interface BlockedPeriod {
  /** YYYY-MM-DD, inclusive. */
  from: string;
  /** YYYY-MM-DD, inclusive. */
  to: string;
  /** HH:MM; with toTime, only this part of each day is blocked. */
  fromTime?: string;
  /** HH:MM, exclusive. */
  toTime?: string;
  /** Said to the guest after "because". */
  reason: string;
  notes: string;
}

export interface SpecialDay {
  services: ServiceHours[];
  notes: string[];
}

export interface VenueCalendar {
  venueName: string;
  timezone: string;
  weeklyHours: Record<Weekday, ServiceHours[]>;
  blocked: BlockedPeriod[];
  /** Keyed by YYYY-MM-DD. */
  specialDays: Record<string, SpecialDay>;
}

export type SheetCalendarResult =
  | { ok: true; calendar: VenueCalendar }
  | { ok: false; problems: string[] };

export const SHEET_TABS = {
  settings: 'Settings',
  hours: 'Hours',
  blocked: 'Blocked',
  specialHours: 'Special Hours',
} as const;

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const US_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
const CLOCK = /^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*(am|pm|a\.m\.|p\.m\.)?$/i;
/** Google Sheets day 0 (1899-12-30) in Unix days. */
const SHEETS_EPOCH_UNIX_DAYS = -25569;
const SHEETS_YEAR_2000 = 36526;

function normalizeKey(value: SheetCell): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

function text(value: SheetCell): string {
  return String(value ?? '').trim();
}

function isBlank(row: SheetCell[]): boolean {
  return row.every((cell) => text(cell) === '');
}

export function isRealIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const d = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function isoFromParts(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function parseSheetDate(value: SheetCell): string | null {
  if (typeof value === 'number') {
    // Below 2000-01-01 it's a typo (a year or day typed as a number), not a date.
    if (!Number.isFinite(value) || value < SHEETS_YEAR_2000) return null;
    const unixDays = Math.floor(value) + SHEETS_EPOCH_UNIX_DAYS;
    return new Date(unixDays * 86_400_000).toISOString().slice(0, 10);
  }
  const s = text(value);
  const us = US_DATE.exec(s);
  const iso = us
    ? isoFromParts(Number(us[3]), Number(us[1]), Number(us[2]))
    : s;
  return isRealIsoDate(iso) ? iso : null;
}

export function parseSheetTime(value: SheetCell): string | null {
  if (typeof value === 'number' && value >= 0 && value < 1) {
    const minutes = Math.min(Math.round(value * 1440), 1439);
    return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  }
  const m = CLOCK.exec(text(value));
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = Number(m[2] ?? '0');
  const meridiem = m[3]?.toLowerCase().replace(/\./g, '');
  if (minute > 59) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (meridiem === 'pm' ? 12 : 0);
  } else if (hour > 23 || m[2] === undefined) {
    return null;
  }
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function parseWeekday(value: SheetCell): Weekday | null {
  const s = normalizeKey(value).replace(/[^a-z]/g, '');
  if (s.length < 3) return null;
  return WEEKDAYS.find((d) => d === s || d.startsWith(s)) ?? null;
}

export function isValidTimezone(tz: string): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function columnLetter(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function findTab(tabs: SheetTabs, name: string): SheetCell[][] | undefined {
  const wanted = normalizeKey(name);
  const key = Object.keys(tabs).find((t) => normalizeKey(t) === wanted);
  return key === undefined ? undefined : tabs[key];
}

/** Rows below the header as {column: cell}, with their 1-based sheet row number. */
function records(
  rows: SheetCell[][],
  tab: string,
  required: string[],
  optional: string[],
  problems: string[],
): { row: number; get: (column: string) => SheetCell }[] {
  const headerIndex = rows.findIndex((r) => !isBlank(r));
  if (headerIndex === -1) return [];
  const header = rows[headerIndex].map(normalizeKey);
  const missing = required.filter((c) => !header.includes(c));
  // A misspelled optional column (start_time for from_time) would otherwise be
  // read as empty and turn a part-day block into a whole-day one.
  const known = [...required, ...optional];
  const unknown = header.filter((h) => h && !known.includes(h));
  if (missing.length || unknown.length) {
    if (missing.length)
      problems.push(`${tab}: missing column(s) ${missing.join(', ')}`);
    if (unknown.length)
      problems.push(
        `${tab}: unknown column(s) ${unknown.join(', ')} (expected ${known.join(', ')})`,
      );
    return [];
  }
  return rows
    .slice(headerIndex + 1)
    .map((cells, i) => ({ cells, row: headerIndex + i + 2 }))
    .filter(({ cells }) => !isBlank(cells))
    .filter(({ cells, row }) => {
      // A value under no header is almost always a row typed or pasted one
      // column off; ignoring it could drop a whole block.
      const stray = cells.findIndex((c, i) => !header[i] && text(c) !== '');
      if (stray === -1) return true;
      problems.push(
        `${tab} row ${row}: column ${columnLetter(stray)} has a value but no header (is the row shifted?)`,
      );
      return false;
    })
    .map(({ cells, row }) => ({
      row,
      get: (column: string) => cells[header.indexOf(column)],
    }));
}

function parseService(
  get: (column: string) => SheetCell,
  where: string,
  problems: string[],
): ServiceHours | null {
  const service = text(get('service'));
  const open = parseSheetTime(get('open'));
  const close = parseSheetTime(get('close'));
  const before = problems.length;
  if (!service) problems.push(`${where}: service is empty`);
  if (!open)
    problems.push(`${where}: open "${text(get('open'))}" is not a time`);
  if (!close)
    problems.push(`${where}: close "${text(get('close'))}" is not a time`);
  if (open && close && open >= close)
    problems.push(`${where}: open must be before close`);
  return problems.length === before
    ? { service, open: open!, close: close! }
    : null;
}

function parseSettings(
  rows: SheetCell[][],
  problems: string[],
): { venueName: string; timezone: string } {
  const settings = new Map<string, string>();
  for (const row of rows) {
    const key = normalizeKey(row[0]);
    if (key && key !== 'key') settings.set(key, text(row[1]));
  }
  const venueName = settings.get('venue_name') ?? '';
  const timezone = settings.get('timezone') ?? '';
  if (!venueName) problems.push('Settings: venue_name is missing');
  if (!timezone) problems.push('Settings: timezone is missing');
  else if (!isValidTimezone(timezone))
    problems.push(
      `Settings: timezone "${timezone}" is not a valid time zone (use e.g. America/New_York)`,
    );
  return { venueName, timezone };
}

export function parseSheetCalendar(tabs: SheetTabs): SheetCalendarResult {
  const problems: string[] = [];
  const settingsRows = findTab(tabs, SHEET_TABS.settings);
  const hoursRows = findTab(tabs, SHEET_TABS.hours);
  const blockedRows = findTab(tabs, SHEET_TABS.blocked);
  const specialRows = findTab(tabs, SHEET_TABS.specialHours) ?? [];
  for (const [name, rows] of [
    [SHEET_TABS.settings, settingsRows],
    [SHEET_TABS.hours, hoursRows],
    [SHEET_TABS.blocked, blockedRows],
  ] as const) {
    if (!rows) problems.push(`the sheet has no "${name}" tab`);
  }
  if (problems.length) return { ok: false, problems };

  const { venueName, timezone } = parseSettings(settingsRows!, problems);

  const weeklyHours = Object.fromEntries(
    WEEKDAYS.map((d) => [d, [] as ServiceHours[]]),
  ) as Record<Weekday, ServiceHours[]>;
  for (const { row, get } of records(
    hoursRows!,
    SHEET_TABS.hours,
    ['day', 'service', 'open', 'close'],
    ['notes'],
    problems,
  )) {
    const where = `Hours row ${row}`;
    const day = parseWeekday(get('day'));
    if (!day)
      problems.push(`${where}: day "${text(get('day'))}" is not a weekday`);
    const service = parseService(get, where, problems);
    if (day && service) weeklyHours[day].push(service);
  }
  if (!problems.length && WEEKDAYS.every((d) => !weeklyHours[d].length))
    problems.push('Hours: no open day at all');

  const blocked: BlockedPeriod[] = [];
  for (const { row, get } of records(
    blockedRows!,
    SHEET_TABS.blocked,
    ['from_date', 'reason'],
    ['to_date', 'from_time', 'to_time', 'notes'],
    problems,
  )) {
    const where = `Blocked row ${row}`;
    const before = problems.length;
    const from = parseSheetDate(get('from_date'));
    const to = text(get('to_date')) ? parseSheetDate(get('to_date')) : from;
    if (!from)
      problems.push(
        `${where}: from_date "${text(get('from_date'))}" is not a date`,
      );
    if (!to && text(get('to_date')))
      problems.push(
        `${where}: to_date "${text(get('to_date'))}" is not a date`,
      );
    if (from && to && from > to)
      problems.push(`${where}: to_date is before from_date`);
    const hasFromTime = text(get('from_time')) !== '';
    const hasToTime = text(get('to_time')) !== '';
    const fromTime = hasFromTime ? parseSheetTime(get('from_time')) : undefined;
    const toTime = hasToTime ? parseSheetTime(get('to_time')) : undefined;
    if (hasFromTime !== hasToTime)
      problems.push(
        `${where}: fill both from_time and to_time, or leave both empty for the whole day`,
      );
    if (hasFromTime && !fromTime)
      problems.push(
        `${where}: from_time "${text(get('from_time'))}" is not a time`,
      );
    if (hasToTime && !toTime)
      problems.push(
        `${where}: to_time "${text(get('to_time'))}" is not a time`,
      );
    if (fromTime && toTime && fromTime >= toTime)
      problems.push(`${where}: from_time must be before to_time`);
    const reason = text(get('reason'));
    if (!reason) problems.push(`${where}: reason is empty`);
    if (problems.length === before) {
      blocked.push({
        from: from!,
        to: to!,
        ...(fromTime && toTime ? { fromTime, toTime } : {}),
        reason,
        notes: text(get('notes')),
      });
    }
  }

  const specialDays: Record<string, SpecialDay> = {};
  for (const { row, get } of records(
    specialRows,
    SHEET_TABS.specialHours,
    ['date', 'service', 'open', 'close'],
    ['notes'],
    problems,
  )) {
    const where = `Special Hours row ${row}`;
    const date = parseSheetDate(get('date'));
    if (!date)
      problems.push(`${where}: date "${text(get('date'))}" is not a date`);
    const service = parseService(get, where, problems);
    if (date && service) {
      const day = (specialDays[date] ??= { services: [], notes: [] });
      day.services.push(service);
      const notes = text(get('notes'));
      if (notes) day.notes.push(notes);
    }
  }

  if (problems.length) return { ok: false, problems };
  return {
    ok: true,
    calendar: { venueName, timezone, weeklyHours, blocked, specialDays },
  };
}
