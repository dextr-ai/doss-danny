/**
 * Answers "can a guest book on this date (and time)?" from a venue calendar.
 *
 * The wording of say_to_guest and instruction comes from offline evals of
 * the voice agent (240/240 scenarios): models paraphrase a reason with the
 * wrong weekday and invent dates past a short list, so the answer carries the
 * exact sentence to say and the only dates the agent may offer.
 */
import {
  BlockedPeriod,
  isRealIsoDate,
  parseWeekday,
  ServiceHours,
  VenueCalendar,
  Weekday,
  WEEKDAYS,
} from './sheetCalendar';

export type DateCheckStatus =
  | 'OPEN'
  | 'BLOCKED'
  | 'OUTSIDE_HOURS'
  | 'DATE_IN_PAST'
  | 'TIME_IN_PAST'
  | 'DAY_DATE_MISMATCH'
  | 'INVALID_DATE'
  | 'INVALID_TIME'
  | 'CHECK_UNAVAILABLE';

export interface DateCheckRequest {
  /** YYYY-MM-DD. */
  date: string;
  /** HH:MM (24h), optional. */
  time?: string;
  /** The weekday the guest said ("Saturday"), to catch a wrong date conversion. */
  day_of_week_said?: string;
}

export interface OpenDate {
  date: string;
  spoken: string;
  hours: string;
}

export interface BlockedTime {
  from: string;
  to: string;
  spoken: string;
  reason: string;
  notes: string;
}

export interface DateCheckResult {
  status: DateCheckStatus;
  venue_name?: string;
  date?: string;
  spoken_date?: string;
  time?: string;
  spoken_time?: string;
  /** Opening hours on this date, e.g. "dinner 5 PM to 8 PM". */
  hours?: string;
  reason?: string;
  notes?: string;
  /** Parts of an open day that are blocked (only when no time was given). */
  blocked_times?: BlockedTime[];
  next_open_dates?: OpenDate[];
  next_open_same_weekday?: OpenDate[];
  say_to_guest?: string;
  /** CHECK_UNAVAILABLE only: what is wrong with the sheet, for whoever fixes it. */
  problems?: string[];
  instruction: string;
}

/** The venue's own date and HH:MM, so daylight saving and the server's zone never matter. */
export interface VenueNow {
  date: string;
  time: string;
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const HH_MM = /^([01]\d|2[0-3]):[0-5]\d$/;
const NEXT_OPEN_COUNT = 3;
const SAME_WEEKDAY_COUNT = 2;
const SEARCH_DAYS = 400;

const OFFER_ONLY =
  'Offer ONLY dates from next_open_dates or next_open_same_weekday; for any other date, check it first.';
const NOTHING_BOOKED = 'This tool only checks dates; nothing was booked.';

export function nowIn(timezone: string, at: Date = new Date()): VenueNow {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
  };
}

function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function weekdayOf(iso: string): Weekday {
  return WEEKDAYS[new Date(`${iso}T12:00:00Z`).getUTCDay()];
}

function title(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function ordinal(n: number): string {
  if (n % 100 >= 11 && n % 100 <= 13) return `${n}th`;
  return `${n}${{ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th'}`;
}

export function spokenDate(iso: string): string {
  const [, m, d] = iso.split('-').map(Number);
  return `${title(weekdayOf(iso))}, ${MONTHS[m - 1]} ${ordinal(d)}`;
}

export function spokenTime(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  const minutes = m ? `:${String(m).padStart(2, '0')}` : '';
  return `${h % 12 || 12}${minutes} ${h < 12 ? 'AM' : 'PM'}`;
}

function hoursText(services: ServiceHours[]): string {
  return services
    .map((s) => `${s.service} ${spokenTime(s.open)} to ${spokenTime(s.close)}`)
    .join(', ');
}

function listText(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** A bookable stretch left after part-day blocks; `until` ends just before a block. */
interface OpenStretch {
  service: string;
  open: string;
  close: string;
  until?: boolean;
}

/** The parts of each service no part-day block covers (blocks end exclusive, services close inclusive). */
function stillOpen(
  services: ServiceHours[],
  blocks: BlockedPeriod[],
): OpenStretch[] {
  let pieces: OpenStretch[] = services;
  for (const b of blocks) {
    pieces = pieces.flatMap((s) => {
      if (b.toTime! <= s.open || b.fromTime! > s.close) return [s];
      const out: OpenStretch[] = [];
      if (s.open < b.fromTime!)
        out.push({ ...s, close: b.fromTime!, until: true });
      if (b.toTime! <= s.close) out.push({ ...s, open: b.toTime! });
      return out;
    });
  }
  return pieces;
}

function stillOpenText(
  services: ServiceHours[],
  blocks: BlockedPeriod[],
  notBefore?: string,
): string {
  const stretches = stillOpen(services, blocks)
    .filter(
      (s) =>
        !notBefore || (s.until ? s.close > notBefore : s.close >= notBefore),
    )
    .map((s) =>
      notBefore && s.open < notBefore ? { ...s, open: notBefore } : s,
    );
  const open = [
    ...new Set(
      stretches.map((s) =>
        s.open === s.close && !s.until
          ? `${s.service} at ${spokenTime(s.open)}`
          : `${s.service} ${spokenTime(s.open)} ${s.until ? 'until' : 'to'} ${spokenTime(s.close)}`,
      ),
    ),
  ];
  return open.length
    ? `We can still take reservations that day for ${listText(open)}.`
    : 'There are no other times available that day.';
}

/** Reasons are dropped into "because …", so a typed full stop would double up. */
function trimEnd(s: string): string {
  return s.trim().replace(/[.!?]+$/, '');
}

function servicesOn(cal: VenueCalendar, iso: string): ServiceHours[] {
  return cal.specialDays[iso]?.services ?? cal.weeklyHours[weekdayOf(iso)];
}

function notesOn(cal: VenueCalendar, iso: string): string {
  return (cal.specialDays[iso]?.notes ?? []).join(' ');
}

function wholeDayBlock(
  cal: VenueCalendar,
  iso: string,
): BlockedPeriod | undefined {
  return cal.blocked.find((b) => !b.fromTime && b.from <= iso && iso <= b.to);
}

function partBlocks(cal: VenueCalendar, iso: string): BlockedPeriod[] {
  return cal.blocked.filter((b) => b.fromTime && b.from <= iso && iso <= b.to);
}

/** Why the whole date can't be booked, or null when some service is open. */
function closedOn(
  cal: VenueCalendar,
  iso: string,
): { reason: string; notes: string } | null {
  const block = wholeDayBlock(cal, iso);
  if (block) return { reason: block.reason, notes: block.notes };
  if (!servicesOn(cal, iso).length) {
    const closedDays = WEEKDAYS.filter((d) => !cal.weeklyHours[d].length).map(
      (d) => `${title(d)}s`,
    );
    return {
      reason: `${cal.venueName} is closed on ${listText(closedDays)}`,
      notes: '',
    };
  }
  return null;
}

function nextOpen(
  cal: VenueCalendar,
  afterIso: string,
  today: string,
  count: number,
  onlyWeekday?: Weekday,
): OpenDate[] {
  const out: OpenDate[] = [];
  let day = afterIso > today ? afterIso : today;
  for (let i = 0; i < SEARCH_DAYS && out.length < count; i++) {
    day = addDays(day, 1);
    if (closedOn(cal, day)) continue;
    if (onlyWeekday && weekdayOf(day) !== onlyWeekday) continue;
    out.push({
      date: day,
      spoken: spokenDate(day),
      hours: hoursText(servicesOn(cal, day)),
    });
  }
  return out;
}

function blockedAnswer(
  cal: VenueCalendar,
  iso: string,
  today: string,
  reason: string,
  notes: string,
  time?: string,
): DateCheckResult {
  const alternatives = nextOpen(cal, iso, today, NEXT_OPEN_COUNT);
  const sameWeekday = nextOpen(
    cal,
    iso,
    today,
    SAME_WEEKDAY_COUNT,
    weekdayOf(iso),
  );
  // Closures between the asked date and the next open one, so the guest hears why those days are skipped too.
  const skipped = alternatives.length
    ? cal.blocked.filter(
        (b) =>
          !b.fromTime &&
          b.from > iso &&
          b.from <= alternatives[0].date &&
          b.reason !== reason,
      )
    : [];
  const when = time
    ? `${spokenDate(iso)} at ${spokenTime(time)}`
    : spokenDate(iso);
  let say = `I'm sorry, we can't take a reservation on ${when}, because ${trimEnd(reason)}.`;
  for (const b of skipped) {
    const days =
      b.from === b.to
        ? spokenDate(b.from)
        : `${spokenDate(b.from)} through ${spokenDate(b.to)}`;
    say += ` We're also closed on ${days}, because ${trimEnd(b.reason)}.`;
  }
  if (alternatives.length) {
    say += ` The next days we're open are ${listText(alternatives.map((a) => `${a.spoken} (${a.hours})`))}.`;
  }
  if (sameWeekday.length) {
    const day = title(weekdayOf(iso));
    say += ` If you'd prefer a ${day}, the next open ${day}s are ${listText(sameWeekday.map((a) => a.spoken))}.`;
  }
  return {
    status: 'BLOCKED',
    venue_name: cal.venueName,
    date: iso,
    spoken_date: spokenDate(iso),
    ...(time ? { time, spoken_time: spokenTime(time) } : {}),
    reason,
    notes,
    next_open_dates: alternatives,
    next_open_same_weekday: sameWeekday,
    say_to_guest: say,
    instruction: `Tell the guest say_to_guest in your own words but keep every day and date exactly as written. notes is extra detail you may share if it helps. ${OFFER_ONLY} ${NOTHING_BOOKED}`,
  };
}

export function checkDate(
  cal: VenueCalendar,
  req: DateCheckRequest,
  now: VenueNow,
): DateCheckResult {
  const venue = cal.venueName;
  const iso = req.date.trim();
  const today = now.date;
  if (!isRealIsoDate(iso)) {
    return {
      status: 'INVALID_DATE',
      venue_name: venue,
      instruction:
        'Ask the guest which date they would like, then check again with the date as YYYY-MM-DD.',
    };
  }
  const time = req.time?.trim() || undefined;
  if (time && !HH_MM.test(time)) {
    return {
      status: 'INVALID_TIME',
      venue_name: venue,
      date: iso,
      spoken_date: spokenDate(iso),
      instruction:
        'Ask the guest what time they would like, then check again with the time as HH:MM (24-hour).',
    };
  }
  if (iso < today) {
    return {
      status: 'DATE_IN_PAST',
      venue_name: venue,
      date: iso,
      spoken_date: spokenDate(iso),
      instruction: `${spokenDate(iso)} is in the past (today is ${spokenDate(today)}). Ask the guest which upcoming date they mean.`,
    };
  }
  const daySaid = parseWeekday(req.day_of_week_said);
  if (daySaid && daySaid !== weekdayOf(iso)) {
    return {
      status: 'DAY_DATE_MISMATCH',
      venue_name: venue,
      date: iso,
      spoken_date: spokenDate(iso),
      instruction: `The guest said ${title(daySaid)}, but ${iso} is ${spokenDate(iso)}. Ask the guest which they meant, then check again.`,
    };
  }

  const closed = closedOn(cal, iso);
  if (closed)
    return blockedAnswer(cal, iso, today, closed.reason, closed.notes, time);

  if (time && iso === today && time < now.time) {
    const later = servicesOn(cal, iso).filter((s) => now.time <= s.close);
    const laterText = later.length
      ? `a later time today (${hoursText(later)}) or another date`
      : 'another date';
    return {
      status: 'TIME_IN_PAST',
      venue_name: venue,
      date: iso,
      spoken_date: spokenDate(iso),
      time,
      spoken_time: spokenTime(time),
      instruction: `${spokenTime(time)} today has already passed (it's ${spokenTime(now.time)} now). Ask the guest for ${laterText}.`,
    };
  }

  // Today only offers the services that haven't ended yet.
  const services = servicesOn(cal, iso).filter(
    (s) => iso !== today || now.time <= s.close,
  );
  if (!services.length) {
    return blockedAnswer(
      cal,
      iso,
      today,
      `${venue} has finished for today (it's ${spokenTime(now.time)} now)`,
      '',
      time,
    );
  }
  const hours = hoursText(services);
  const dayNotes = notesOn(cal, iso);
  const open = {
    venue_name: venue,
    date: iso,
    spoken_date: spokenDate(iso),
    hours,
    ...(dayNotes ? { notes: dayNotes } : {}),
  };

  if (!time) {
    const blockedTimes = partBlocks(cal, iso).map((b) => ({
      from: b.fromTime!,
      to: b.toTime!,
      spoken: `${spokenTime(b.fromTime!)} to ${spokenTime(b.toTime!)}`,
      reason: b.reason,
      notes: b.notes,
    }));
    const partly = blockedTimes.length
      ? ` Some times that day are blocked (blocked_times): don't offer them, and check again once the guest picks a time.`
      : '';
    return {
      status: 'OPEN',
      ...open,
      ...(blockedTimes.length ? { blocked_times: blockedTimes } : {}),
      instruction: `${spokenDate(iso)} is open (${hours}).${partly} Tell the guest it's available using the full date exactly as "${spokenDate(iso)}", never only a weekday or "tomorrow". No time was checked: once the guest picks a time, call this tool again with that time before taking any other booking details. ${NOTHING_BOOKED}`,
    };
  }

  const timed = { ...open, time, spoken_time: spokenTime(time) };
  if (!services.some((s) => s.open <= time && time <= s.close)) {
    return {
      status: 'OUTSIDE_HOURS',
      ...timed,
      instruction: `${spokenTime(time)} is outside our hours on ${spokenDate(iso)} (${hours}). Ask the guest for a time in that window.`,
    };
  }
  const block = partBlocks(cal, iso).find(
    (b) => b.fromTime! <= time && time < b.toTime!,
  );
  if (block) {
    const from = spokenTime(block.fromTime!);
    const to = spokenTime(block.toTime!);
    return {
      status: 'BLOCKED',
      ...timed,
      reason: block.reason,
      notes: block.notes,
      say_to_guest: `I'm sorry, we can't take a reservation on ${spokenDate(iso)} between ${from} and ${to}, because ${trimEnd(block.reason)}. ${stillOpenText(services, partBlocks(cal, iso), iso === today ? now.time : undefined)}`,
      instruction: `Tell the guest say_to_guest in your own words but keep every day, date and time exactly as written. notes is extra detail you may share if it helps. Check again before confirming any other time. ${NOTHING_BOOKED}`,
    };
  }
  return {
    status: 'OPEN',
    ...timed,
    instruction: `${spokenDate(iso)} at ${spokenTime(time)} is open. Tell the guest it's available using the full date and time exactly as "${spokenDate(iso)} at ${spokenTime(time)}", never only a weekday or "tomorrow". ${NOTHING_BOOKED}`,
  };
}
