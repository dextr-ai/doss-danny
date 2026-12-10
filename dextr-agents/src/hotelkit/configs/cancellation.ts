import { z } from 'zod';
import { defined, defineConfig, list, money, rooms, unitGroups } from './types.js';

// Overrides only change what they list; the fee defaults to 0 on the base rule only.
const Rule = z.strictObject({
  deadline_days: z.number().int().nonnegative(),
  fee: z.number().nonnegative().optional(),
  // What Danny says; use {{rules.cancellation.base.deadline_days}} / {{...fee}} for the numbers.
  text: z.string().optional(),
});
const Base = Rule.extend({ fee: z.number().nonnegative().default(0) });

// Refund tiers by how far ahead the guest cancels. The first tier whose min_days_before the cancellation
// meets applies (tiers are checked from the most days down). Without tiers: deadline_days and fee decide.
const Tier = z.strictObject({
  min_days_before: z.number().int().nonnegative(),
  outcome: z.enum(['refund', 'credit', 'none']), // full refund (less fee) / credit for a future stay / nothing back
  fee: z.number().nonnegative().optional(),
});
export type CancellationTier = z.infer<typeof Tier>;

const ruleText = (r: { deadline_days: number; fee?: number }) =>
  `free to cancel up to ${r.deadline_days} days before arrival${r.fee ? ` (less a ${money(r.fee)} fee)` : ''}`;
const OUTCOME = { refund: 'full refund', credit: 'credit for a future stay, no refund', none: 'no refund or credit' };
export const tierText = (t: CancellationTier, next?: CancellationTier) =>
  `${next ? `${t.min_days_before}–${next.min_days_before - 1}` : `${t.min_days_before}+`} days before arrival: ${OUTCOME[t.outcome]}${t.fee ? ` (less a ${money(t.fee)} fee)` : ''}`;
/** Tiers from the most days before arrival down. */
export const sortedTiers = (tiers: CancellationTier[]) => [...tiers].sort((a, b) => b.min_days_before - a.min_days_before);

export const cancellation = defineConfig({
  key: 'cancellation',
  title: 'Cancellation',
  description:
    'What a guest gets back when they cancel. Either refund tiers by days before arrival (refund / credit for a future stay / nothing, each with an optional fee), or a single deadline and fee; per-room overrides for the simple form; plus the wording Danny uses. Danny works out the tier from today’s date (cancel_reservation) and explains it before cancelling; whether Danny may cancel itself is reservation_changes.',
  perRoom: true,
  schema: z
    .strictObject({
      base: Base,
      overrides: z.array(Rule.partial().extend({ unit_groups: unitGroups })).default([]),
      tiers: z.array(Tier).optional(),
    })
    .refine((v) => !v.tiers || new Set(v.tiers.map((t) => t.min_days_before)).size === v.tiers.length, { message: 'each tier needs its own min_days_before' })
    .refine((v) => !v.tiers || v.tiers.some((t) => t.min_days_before === 0), { message: 'tiers must include one with min_days_before 0 (the last minute)' }),
  explain: (v, ctx) => {
    if (v.tiers?.length) {
      const t = sortedTiers(v.tiers);
      return list(t.map((x, i) => `${tierText(x, i > 0 ? t[i - 1] : undefined)}.`));
    }
    return list([`All rooms unless listed: ${ruleText(v.base)}.`, ...v.overrides.map((o) => `${rooms(o.unit_groups, ctx)}: ${ruleText({ ...v.base, ...defined(o) })}.`)]);
  },
});
