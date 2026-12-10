import { z } from 'zod';
import { defineConfig, list, money, rooms, unitGroups } from './types.js';

const Tier = z
  .strictObject({
    min_nights: z.number().int().positive().default(1),
    max_nights: z.number().int().positive().optional(),
    type: z.enum(['first_night_plus_tax', 'percentage', 'flat', 'full', 'pms_default']),
    value: z.number().nonnegative().optional(), // % for percentage, $ for flat
  })
  .refine((t) => (t.type !== 'percentage' && t.type !== 'flat') || t.value !== undefined, { message: 'percentage and flat deposits need a value' })
  .refine((t) => t.type !== 'percentage' || (t.value ?? 0) <= 100, { message: 'a percentage deposit is at most 100' });
const tierText = (t: z.infer<typeof Tier>) => {
  const what = { first_night_plus_tax: 'the first night plus tax', percentage: `${t.value}% of the total`, flat: money(t.value ?? 0), full: 'the full amount', pms_default: 'whatever the PMS charges' }[t.type];
  // A tier for every stay needs no "nights" label.
  if (t.min_nights === 1 && !t.max_nights) return `${what} at booking`;
  const nights = t.max_nights ? `stays of ${t.min_nights} to ${t.max_nights} nights` : `stays of ${t.min_nights} nights or more`;
  return `${nights}, ${what} at booking`;
};

export const deposit = defineConfig({
  key: 'deposit',
  title: 'Deposit at booking',
  description: 'How much is collected when a booking is made, by length of stay (tiers matched by nights, in order), optionally different per room. Shown by check_availability as deposit_due_now.',
  perRoom: true,
  schema: z.strictObject({
    tiers: z.array(Tier).min(1),
    overrides: z.array(z.strictObject({ unit_groups: unitGroups, tiers: z.array(Tier).min(1) })).default([]),
  }),
  explain: (v, ctx) =>
    list([...v.overrides.map((o) => `${rooms(o.unit_groups, ctx)}: ${o.tiers.map(tierText).join('; ')}.`), `${v.overrides.length ? 'All other rooms' : 'All rooms'}: ${v.tiers.map(tierText).join('; ')}.`]),
});
