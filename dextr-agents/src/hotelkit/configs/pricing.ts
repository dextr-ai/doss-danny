import { z } from 'zod';
import { and, day, defineConfig, isoDate, list, money, rooms, unitGroups } from './types.js';

export const length_of_stay_discount = defineConfig({
  key: 'length_of_stay_discount',
  title: 'Length-of-stay discounts',
  description:
    'Percentage off the room rate (before tax; taxes and fees stay as quoted) for longer stays. Rules are checked in order and the first match applies (by nights, optionally only for some rooms). Applied by check_availability; ResNexus can’t take a discount, so it is noted on the booking and settled through Dextr.',
  perRoom: true,
  schema: z.strictObject({
    rules: z
      .array(
        z.strictObject({
          min_nights: z.number().int().positive(),
          max_nights: z.number().int().positive().optional(),
          percent: z.number().positive().max(100),
          unit_groups: unitGroups.optional(),
        }),
      )
      .min(1),
  }),
  explain: (v, ctx) =>
    list(
      v.rules.map(
        (r) => `${r.max_nights ? `${r.min_nights} to ${r.max_nights} nights` : `${r.min_nights} nights or more`}: ${r.percent}% off the room rate${r.unit_groups ? `, ${rooms(r.unit_groups, ctx)} only` : ', any room'}.`,
      ),
    ),
});

export const price_quoting = defineConfig({
  key: 'price_quoting',
  title: 'How Danny says prices',
  description:
    'Whether Danny quotes the full total with taxes and fees, or the base rate and says taxes and fees apply (giving the total only when asked). Shapes Danny’s instructions; check_availability returns both numbers.',
  perRoom: false,
  schema: z.strictObject({ style: z.enum(['total', 'base_plus_taxes']).default('total') }),
  explain: (v) => (v.style === 'total' ? 'Danny quotes the total, with taxes and fees included.' : 'Danny quotes the base rate and says taxes and fees apply, and gives the total if the guest asks.'),
});

const Promotion = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string(),
  from: isoDate,
  to: isoDate,
  description: z.string(),
  tiers: z.array(z.strictObject({ until: isoDate, percent: z.number().positive().max(100), code: z.string().optional() })).optional(),
  code: z.string().optional(),
  url: z.string().optional(),
  max_amount: z.number().positive().optional(),
  mention: z.enum(['proactively', 'if_asked']).default('if_asked'),
  // A flat discount when there are no date tiers.
  percent: z.number().positive().max(100).optional(),
  // What the discount comes off: gift cards / extras paid by Danny's link, and room bookings Danny makes
  // (when the guest gives the code, if it has one). Otherwise the promotion is information only.
  applies_to: z.array(z.enum(['gift_cards', 'extras', 'rooms'])).optional(),
  // Rooms only: which room types, and which arrival dates (inclusive), qualify.
  unit_groups: unitGroups.optional(),
  arrival_from: isoDate.optional(),
  arrival_to: isoDate.optional(),
  // Rooms only: with a length-of-stay discount too, the bigger one applies (best) or both do (both).
  with_stay_discount: z.enum(['best', 'both']).default('best'),
});
type Promotion = z.infer<typeof Promotion>;

export const promotions = defineConfig({
  key: 'promotions',
  title: 'Promotions and offers',
  description:
    'Dated offers Danny tells callers about while they run: name, dates, what it is, the discount (optionally stepping down by date), a code or link, limits. Each is mentioned proactively or only if asked. Shown to Danny in a generated prompt section only between from and to (hotel time).',
  perRoom: false,
  schema: z.array(Promotion).default([]),
  explain: (v) => (v.length ? list(v.map(promotionText)) : 'No promotions running.'),
});

/** One promotion in plain words: when, what, the discount and code, limits, and what Danny does with it. */
function promotionText(p: Promotion): string {
  const code = (c?: string) => (c ? ` with code ${c}` : '');
  const discount = p.tiers
    ? p.tiers.map((t) => `${t.percent}% off until ${day(t.until)}${code(t.code)}`).join(', then ')
    : p.percent
      ? `${p.percent}% off${code(p.code)}`
      : p.code
        ? `code ${p.code}`
        : '';
  const offOn = (x: NonNullable<Promotion['applies_to']>[number]) =>
    x !== 'rooms'
      ? `${x.replace('_', ' ')} paid by link`
      : `room bookings${p.arrival_from || p.arrival_to ? ` for arrivals ${p.arrival_from ? day(p.arrival_from) : 'now'} to ${p.arrival_to ? day(p.arrival_to) : 'later'}` : ''}${p.code ? ' when the guest gives the code' : ''} (${p.with_stay_discount === 'both' ? 'on top of the length-of-stay discount' : 'or the length-of-stay discount, whichever is bigger'})`;
  return [
    `${p.name} (${day(p.from)} to ${day(p.to)}). ${p.description}`,
    ...(discount ? [`; ${discount}`] : []),
    ...(p.max_amount ? [`; up to ${money(p.max_amount)} per purchase`] : []),
    `. Danny mentions it ${p.mention === 'proactively' ? 'to every caller while it runs' : 'only if asked'}`,
    ...(p.applies_to?.length ? [`, and takes the discount off ${and(p.applies_to.map(offOn))}`] : []),
    '.',
  ].join('');
}
