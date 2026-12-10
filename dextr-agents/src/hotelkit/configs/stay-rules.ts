import { z } from 'zod';
import { clock, day, defineConfig, isoDate, list, monthDay, yearly } from './types.js';

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const DAY_NAMES: Record<(typeof DAYS)[number], string> = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };
const dayName = (d: (typeof DAYS)[number]) => DAY_NAMES[d];
const Action = z.enum(['refuse', 'take_message']); // refuse: explain the minimum and offer the longer stay
/** What Danny does with a shorter stay under one rule; `offer` is the longer stay he offers ("Friday to Sunday"). */
const actionText = (a: z.infer<typeof Action> | undefined, offer: string) =>
  a === 'take_message' ? '; for a shorter stay Danny takes a message for the team' : a === 'refuse' ? `; for a shorter stay Danny explains and offers ${offer}` : '';
/** The stay Danny offers from an arrival weekday: "Friday to Sunday", or the nights when it starts on several days. */
const weekdayOffer = (days: (typeof DAYS)[number][], nights: number) =>
  days.length === 1 && nights < 7 ? `${dayName(days[0])} to ${dayName(DAYS[(DAYS.indexOf(days[0]) + nights) % 7])}` : `a ${nights}-night stay`;
const year = (iso: string) => Number(iso.slice(0, 4));
type Range = { from: string; to: string; nights: number; note?: string; below_minimum?: z.infer<typeof Action> };
/** Date ranges, with the same range in consecutive years said once ("December 24 to December 31, every year through 2030"). */
const rangeLines = (ranges: Range[]) =>
  yearly(ranges, (r) => [r.from.slice(5), r.to.slice(5), year(r.to) - year(r.from), r.nights, r.note, r.below_minimum].join('|'), (r) => year(r.from)).map(({ item: r, years }) => {
    const when = years.length > 1 ? `${monthDay(r.from)} to ${monthDay(r.to)}, every year through ${years.at(-1)}` : `${day(r.from)} to ${day(r.to)}`;
    return `Arrivals ${when}${r.note ? ` (${r.note})` : ''}: at least ${r.nights} nights${actionText(r.below_minimum, `a ${r.nights}-night stay`)}.`;
  });

export const min_stay = defineConfig({
  key: 'min_stay',
  title: 'Minimum stay',
  description:
    'Minimum nights, by default, for date ranges (by arrival date) and for arrival weekdays (e.g. Friday arrivals need 2 nights), and what Danny does with a shorter stay: refuse (explain and offer the longer stay) or take a message for the team, overall or per rule. Enforced by check_availability and create_reservation.',
  perRoom: false,
  schema: z.strictObject({
    default_nights: z.number().int().positive().default(1),
    ranges: z.array(z.strictObject({ from: isoDate, to: isoDate, nights: z.number().int().positive(), note: z.string().optional(), below_minimum: Action.optional() })).default([]),
    // By arrival weekday: "Friday arrivals need at least 2 nights".
    weekdays: z.array(z.strictObject({ days: z.array(z.enum(DAYS)).min(1), nights: z.number().int().positive(), note: z.string().optional(), below_minimum: Action.optional() })).default([]),
    below_minimum: Action.default('refuse'),
  }),
  explain: (v) =>
    list([
      `At least ${v.default_nights} night${v.default_nights > 1 ? 's' : ''} by default.`,
      ...rangeLines(v.ranges),
      ...v.weekdays.map((w) => `Arrivals on ${w.days.map(dayName).join(', ')}${w.note ? ` (${w.note})` : ''}: at least ${w.nights} nights${actionText(w.below_minimum, weekdayOffer(w.days, w.nights))}.`),
      `${[...v.ranges, ...v.weekdays].some((x) => x.below_minimum) ? 'Otherwise, for' : 'For'} a stay shorter than the minimum, ${v.below_minimum === 'take_message' ? 'Danny takes a message for the team' : 'Danny explains the minimum and offers a longer stay'}.`,
    ]),
});

export const closures = defineConfig({
  key: 'closures',
  title: 'Closures',
  description: 'Dates the property is closed (nights from..to inclusive), why, and sister properties to suggest instead. Danny won’t book those nights.',
  perRoom: false,
  schema: z
    .array(
      z.strictObject({
        from: isoDate,
        to: isoDate,
        reason: z.string(),
        cross_sell: z.array(z.strictObject({ name: z.string(), phone: z.string().optional(), website: z.string().optional() })).default([]),
      }),
    )
    .default([]),
  explain: (v) =>
    v.length
      ? list(v.map((c) => `Closed nights ${day(c.from)} to ${day(c.to)}: ${c.reason}.${c.cross_sell.length ? ` Suggest ${c.cross_sell.map((x) => x.name).join(', ')}.` : ''}`))
      : 'No closures planned.',
});

export const booking_window = defineConfig({
  key: 'booking_window',
  title: 'How far ahead guests can book',
  description: 'Maximum days ahead an arrival can be booked, and what Danny does beyond it (take a message or refuse).',
  perRoom: false,
  schema: z.strictObject({ max_days_ahead: z.number().int().positive(), beyond: z.enum(['take_message', 'refuse']).default('take_message') }),
  explain: (v) => `Guests can book up to ${v.max_days_ahead} days ahead; for later arrivals ${v.beyond === 'refuse' ? 'Danny politely declines' : 'Danny takes a message for the team'}.`,
});

export const same_day_booking = defineConfig({
  key: 'same_day_booking',
  title: 'Same-day bookings',
  description:
    'Whether guests can book for tonight, the cut-off time (HH:MM, hotel time) after which same-day bookings stop, and what Danny does then. Enforced by check_availability and create_reservation.',
  perRoom: false,
  schema: z.strictObject({
    allowed: z.boolean().default(true),
    cutoff_time: z.string().regex(/^\d{2}:\d{2}$/, 'expected HH:MM').optional(),
    after_cutoff: z.enum(['take_message', 'refuse']).default('take_message'),
  }),
  explain: (v) =>
    !v.allowed
      ? 'No same-day bookings: arrivals must be booked at least a day ahead.'
      : v.cutoff_time
        ? `Guests can book for the same day until ${clock(v.cutoff_time)} hotel time; after that ${v.after_cutoff === 'refuse' ? 'Danny politely declines them' : 'Danny takes a message for the team'}.`
        : 'Guests can book for the same day at any time.',
});
