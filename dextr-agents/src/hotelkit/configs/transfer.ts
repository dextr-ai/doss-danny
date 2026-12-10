import { z } from 'zod';
import { and, clock, day, defineConfig, isoDate, list, yearly, yearlyDay } from './types.js';

// Live transfer to a person: only for listed situations, only when a schedule rule matches now (hotel time).
// Otherwise Danny takes a message. Read on every call, so changes apply without re-syncing Vapi.

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const DAY_NAMES = { mon: 'Mondays', tue: 'Tuesdays', wed: 'Wednesdays', thu: 'Thursdays', fri: 'Fridays', sat: 'Saturdays', sun: 'Sundays' };
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'expected HH:MM (24h)');
const e164 = z.string().regex(/^\+[1-9]\d{6,14}$/, 'expected a phone number like +13855550123');

const Rule = z.strictObject({
  days: z.array(z.enum(DAYS)).optional(), // any day if left out
  dates: z.array(isoDate).optional(), // only these dates, if given
  start: hhmm,
  end: hhmm,
  phone: e164,
  name: z.string().optional(), // who answers, e.g. "Sarah": Danny can say who he's putting the caller through to ({name})
}).refine((r) => r.start !== r.end, { message: 'start and end are the same time; for overnight use e.g. 22:00 to 06:00' });
export type TransferRule = z.infer<typeof Rule>;

export const transfer = defineConfig({
  key: 'transfer',
  title: 'Transferring calls to a person',
  description:
    'When Danny puts a caller through to a person live: the situations it may (each an id and a plain description), schedule rules (days or dates, start–end in hotel time, which number), dates it never transfers, and what Danny says. The first matching rule wins. Outside the rules, or for other situations, Danny takes a message. Used by transfer_to_manager.',
  perRoom: false,
  schema: z.strictObject({
    enabled: z.boolean().default(true),
    situations: z.array(z.strictObject({ id: z.string().regex(/^[a-z0-9_]+$/), when: z.string() })).min(1),
    rules: z.array(Rule).min(1),
    blackout_dates: z.array(isoDate).default([]),
    // What Danny says as he transfers. It may use {name}: the matching rule's name, or "a member of our team".
    intro_message: z.string().default('One moment, I’m putting you through to a member of our team.'),
    fallback_message: z.string().default('They aren’t able to pick up right now. I can take a message and have them call you back.'),
    // What the transfer assistant tells the person picking up, before connecting the guest. {hotel} {reason}
    manager_intro: z.string().default('Hi, this is the AI assistant at {hotel}. I have a guest on the line who needs help with: {reason}. Connecting you now.'),
  }),
  explain: (v) =>
    !v.enabled
      ? 'Live transfer is off: Danny takes a message.'
      : list([
          `Danny puts callers through live only for:\n${v.situations.map((s) => `  - ${s.when}`).join('\n')}`,
          ...v.rules.map((r) => `${r.dates ? r.dates.map(day).join(', ') : r.days ? r.days.map((d) => DAY_NAMES[d]).join(', ') : 'Every day'}, ${clock(r.start)} to ${clock(r.end)}${r.start > r.end ? ' overnight' : ''} (hotel time): calls go to ${r.name ? `${r.name} at ` : ''}${r.phone}.`),
          ...(v.blackout_dates.length ? [`Never on ${and(yearly(v.blackout_dates, (d) => d.slice(5), (d) => Number(d.slice(0, 4))).map((g) => yearlyDay(g.item, g.years)))}.`] : []),
          'Otherwise, or if nobody picks up, Danny takes a message.',
        ]),
});
