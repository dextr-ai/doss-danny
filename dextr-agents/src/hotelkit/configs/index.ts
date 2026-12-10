import { z } from 'zod';
import type { ConfigType, ExplainContext } from './types.js';
import { pets } from './pets.js';
import { deposit } from './deposit.js';
import { cancellation } from './cancellation.js';
import { booking_window, closures, min_stay, same_day_booking } from './stay-rules.js';
import { length_of_stay_discount, price_quoting, promotions } from './pricing.js';
import { alternative_dates, occupancy, reservation_changes, reservation_lookup } from './bookings.js';
import { transfer } from './transfer.js';
import { blocklist, escalation } from './escalation.js';
import { catalog, events, staff_tasks } from './dextr-pms.js';
import { payments } from './payments.js';

export type { ConfigType, ExplainContext } from './types.js';
export type { CatalogItem, TaskType } from './dextr-pms.js';
export { TASK_TYPE_IDS } from './dextr-pms.js';
export type { CancellationTier } from './cancellation.js';
export type { TransferRule } from './transfer.js';

/** Every config type hotels can set in rules.yaml. To add one: write its module, list it here and in RulesSchema. */
export const CONFIG_TYPES = [
  pets, deposit, cancellation, min_stay, closures, booking_window, same_day_booking, occupancy, alternative_dates, length_of_stay_discount, price_quoting, promotions,
  reservation_lookup, reservation_changes, escalation, transfer, events, catalog, blocklist, staff_tasks, payments,
] as const;

/** rules.yaml: one entry per config type (optional, or defaulted when absent). Unknown keys are refused. */
export const RulesSchema = z
  .object({
    pets: pets.schema.optional(),
    deposit: deposit.schema.optional(),
    cancellation: cancellation.schema.optional(),
    min_stay: min_stay.schema.optional(),
    closures: closures.schema, // defaults to []
    booking_window: booking_window.schema.optional(),
    same_day_booking: same_day_booking.schema.optional(),
    occupancy: occupancy.schema.optional(),
    alternative_dates: alternative_dates.schema.optional(),
    length_of_stay_discount: length_of_stay_discount.schema.optional(),
    price_quoting: price_quoting.schema.optional(),
    promotions: promotions.schema, // defaults to []
    reservation_lookup: reservation_lookup.schema.optional(),
    reservation_changes: reservation_changes.schema.optional(),
    transfer: transfer.schema.optional(),
    escalation: escalation.schema, // defaults to {}
    events: events.schema, // defaults to []
    catalog: catalog.schema, // defaults to { items: [] }
    blocklist: blocklist.schema, // defaults to []
    staff_tasks: staff_tasks.schema, // defaults: every kind of job on, default wording
    payments: payments.schema.optional(),
  })
  .strict();
export type Rules = z.infer<typeof RulesSchema>;

export const configType = (key: string) => CONFIG_TYPES.find((t) => t.key === key);

/** One config type's current setting in plain language, or undefined if it isn't set. */
export function explainConfig(rules: Rules, key: string, ctx: ExplainContext): string | undefined {
  const t = configType(key);
  const value = (rules as Record<string, unknown>)[key];
  if (!t || value === undefined) return undefined;
  return (t as ConfigType).explain(value, ctx);
}
