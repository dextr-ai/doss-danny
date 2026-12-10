import { z } from 'zod';
import type { Client } from '@libsql/client';
import type { Channel, HotelBundle } from '../../hotelkit/schema.js';
import { renderValues } from '../../hotelkit/prompt.js';
import * as R from '../../hotelkit/rules.js';
import { sortedTiers, tierText } from '../../hotelkit/configs/cancellation.js';
import type * as rn from '../../pms/resnexus.js';
import type { SmsCreds } from '../../sms.js';
import type { PaymentProvider } from '../../payments/provider.js';

// What every Danny tool gets, and small helpers they share. Tools hold no hotel-specific behaviour:
// everything they decide comes from the hotel's config (rules.yaml, hotel.yaml, tools.yaml).

export type ToolCtx = {
  bundle: HotelBundle;
  pms: rn.ResNexusCreds;
  sms: SmsCreds | null;
  db: Client;
  callId?: string;
  callerPhone?: string;
  channel?: Channel; // which agent is calling the tool (default voice)
  now?: Date;
  controlUrl?: string; // Vapi live call control (transfers), when on a phone call
  payments?: PaymentProvider | null; // payment links (Stripe-compatible), when set up
};

export type Tool<S extends z.ZodType> = {
  description: string;
  schema: S;
  // PMS capabilities this tool needs (pms/<provider>/capabilities.yaml), checked by `pnpm check`.
  requires_pms: string[];
  run: (ctx: ToolCtx, args: z.infer<S>) => Promise<unknown>;
};
export const tool = <S extends z.ZodType>(t: Tool<S>) => t;

export const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('YYYY-MM-DD');
export const today = (ctx: ToolCtx) => R.todayIn(ctx.bundle.hotel.timezone, ctx.now);
export const nowTime = (ctx: ToolCtx) => R.timeIn(ctx.bundle.hotel.timezone, ctx.now);
export const money2 = (n: number) => Math.round(n * 100) / 100;
export const lodging = (ctx: ToolCtx, id: number | string) => !ctx.bundle.hotel.pms.hidden_unit_groups.includes(String(id));
export const roomName = (ctx: ToolCtx, id: string) => ctx.bundle.hotel.rooms[id];

/** Fills {placeholders} in a configured message template. */
export const fill = (template: string, values: Record<string, string | number>) => template.replace(/\{(\w+)\}/g, (m, k: string) => (k in values ? String(values[k]) : m));

export function describePets(p: R.PetPolicy): string {
  if (!p.allowed) return 'no pets';
  const fee = !p.fee || p.fee.amount === 0 ? 'free' : `$${p.fee.amount} ${p.fee.per.replaceAll('_', ' ')}`;
  return `pets allowed${p.max_per_room !== undefined ? ` (max ${p.max_per_room})` : ''}, ${fee}`;
}

/** The cancellation terms for one room type, its text rendered with that room's own (merged) values. */
export function cancellationTerms(b: HotelBundle, unitGroupId: string) {
  // Tiers, when set, are what cancel_reservation enforces for every room: quote the same terms at booking.
  const tiers = b.rules.cancellation?.tiers;
  if (tiers?.length) {
    const t = sortedTiers(tiers);
    return { text: t.map((x, i) => `${tierText(x, i > 0 ? t[i - 1] : undefined)}.`).join(' ') };
  }
  const policy = R.cancellationFor(b.rules, unitGroupId);
  if (!policy) return undefined;
  const scoped = { ...b, rules: { ...b.rules, cancellation: { ...b.rules.cancellation!, base: { ...b.rules.cancellation!.base, ...policy } } } };
  return { deadline_days: policy.deadline_days, fee: policy.fee, text: policy.text ? renderValues(policy.text, scoped) : undefined };
}
