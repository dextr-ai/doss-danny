import { z } from 'zod';
import { day, defineConfig, isoDate, list, money, rooms, unitGroups } from './types.js';

// Things ResNexus can't sell or track through its API, so Dextr PMS does (see pms/<provider>/capabilities.yaml).

export const events = defineConfig({
  key: 'events',
  title: 'Events',
  description:
    'Hotel events (dinners, holidays, private events): dates, price, capacity (null = unlimited), how guests book, and whether Danny mentions them to guests booking those dates. Seats can be sold as catalog items of kind event_seat.',
  perRoom: false,
  schema: z
    .array(
      z.strictObject({
        id: z.string(),
        name: z.string(),
        date: isoDate,
        end_date: isoDate.optional(),
        description: z.string(),
        price: z.number().nonnegative().optional(),
        price_unit: z.string().default('per person'),
        capacity: z.number().int().positive().nullable().default(null),
        // request: guests reserve through Danny with the event's catalog seat item (event_id), paid by link if payments say so.
        booking: z.enum(['request', 'take_message', 'transfer', 'info_only']).default('take_message'),
        cross_sell: z.boolean().default(false),
      }),
    )
    .default([]),
  explain: (v) =>
    v.length
      ? list(v.map((e) => `${e.name} on ${day(e.date)}${e.end_date ? ` to ${day(e.end_date)}` : ''}${e.price !== undefined ? `, ${money(e.price)} ${e.price_unit}` : ''}${e.capacity ? `, ${e.capacity} spots` : ''}; ${({ request: 'guests reserve seats with Danny', take_message: 'Danny takes a message to book', transfer: 'Danny puts callers through to book', info_only: 'information only' } as const)[e.booking]}${e.cross_sell ? '; Danny mentions it to guests staying then' : ''}.`))
      : 'No events.',
});

const Item = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string(),
  kind: z.enum(['add_on', 'retail', 'gift_card', 'event_seat']),
  description: z.string(),
  price: z.number().nonnegative(),
  price_unit: z.enum(['each', 'per_stay', 'per_night', 'per_person']).default('each'),
  // null = unlimited; otherwise units available (Dextr PMS subtracts orders), in total or per night.
  inventory: z.number().int().nonnegative().nullable().default(null),
  inventory_per: z.enum(['total', 'night']).default('total'),
  max_per_order: z.number().int().positive().default(4),
  unit_groups: unitGroups.optional(), // only for these rooms
  event_id: z.string().optional(), // for event_seat
  // request: Danny records an order in Dextr PMS for staff to confirm; take_message: message only; info_only: just describe it.
  how_to_buy: z.enum(['request', 'take_message', 'info_only']).default('request'),
  active: z.boolean().default(true),
  // Gift cards: the amounts guests can choose (price is the default amount).
  amounts: z.array(z.number().positive()).optional(),
});
export type CatalogItem = z.infer<typeof Item>;

export const catalog = defineConfig({
  key: 'catalog',
  title: 'Extras for sale (Dextr PMS)',
  description:
    'Add-ons (early check-in, late check-out, firepits…), retail, gift cards and event seats Danny can offer. ResNexus has no API for these, so Dextr PMS keeps the catalog here and records orders. Inventory null = unlimited. Danny lists them with list_extras and records requests with request_extra.',
  perRoom: true,
  schema: z.strictObject({ items: z.array(Item).default([]) }).prefault({}),
  explain: (v, ctx) =>
    v.items.filter((i) => i.active).length
      ? list(
          v.items
            .filter((i) => i.active)
            .map((i) => {
              const price = i.amounts?.length ? i.amounts.map(money).join(', ').replace(/, ([^,]+)$/, ' or $1') : i.price_unit === 'each' ? money(i.price) : `${money(i.price)} ${i.price_unit.replace('_', ' ')}`;
              const limits = `${i.inventory !== null ? `, ${i.inventory} available${i.inventory_per === 'night' ? ' a night' : ''}` : ''}${i.unit_groups ? `, ${rooms(i.unit_groups, ctx)} only` : ''}`;
              return `${i.name}: ${price}${limits}. ${i.description}`;
            }),
        )
      : 'Nothing for sale yet.',
});

// ---- jobs for the team: what ResNexus can't take by API ----

const TASK_TYPES = {
  pet_fee: { title: 'Pet fees', does: 'adding the pet fee to a booking Danny made', text: 'Add the {amount} pet fee ({pets} pet(s), {nights} night(s)) to {booking} in ResNexus.' },
  stay_discount: { title: 'Stay discounts', does: 'taking a length-of-stay discount off a booking', text: 'Apply the {percent}% length-of-stay discount (-{amount}) to {booking} in ResNexus.' },
  promo_discount: { title: 'Promotion discounts', does: 'taking a promotion discount off a booking', text: 'Apply the {item} discount ({percent}%, -{amount}) to {booking} in ResNexus.' },
  add_on: { title: 'Extras sold', does: 'adding an extra a guest bought to their booking', text: 'Add {quantity} × {item} ({amount}) for {guest} to {booking} in ResNexus.' },
  gift_card: { title: 'Gift cards', does: 'issuing a gift card a guest bought', text: 'Issue a {amount} gift card in ResNexus for {guest} ({phone}).' },
  unpaid_deposit: { title: 'Unpaid deposits', does: "following up on a deposit that wasn't paid before its link ran out", text: 'The {amount} deposit for {booking} wasn’t paid before the link expired: {outcome}.' },
  follow_up: { title: 'Payment follow-ups', does: 'sorting out a payment that needs a person, e.g. a refund after a cancellation', text: '{outcome}' },
} as const;
export type TaskType = keyof typeof TASK_TYPES;
export const TASK_TYPE_IDS = Object.keys(TASK_TYPES) as TaskType[];
const taskSetting = (text: string) => z.strictObject({ create: z.boolean().default(true), text: z.string().min(1).default(text) }).prefault({});

export const staff_tasks = defineConfig({
  key: 'staff_tasks',
  title: 'Jobs for the team in ResNexus',
  description:
    'What ResNexus can’t take through its API becomes a job for the team in Dextr PMS: pet fees and stay discounts on bookings Danny made, extras and gift cards sold, unpaid deposits. Per kind: whether a job is created and its wording, with placeholders {booking} {confirmation} {amount} {pets} {nights} {percent} {item} {quantity} {guest} {phone} {outcome}. Staff see and close jobs through DOSS.',
  perRoom: false,
  schema: z
    .strictObject(Object.fromEntries(Object.entries(TASK_TYPES).map(([k, t]) => [k, taskSetting(t.text)])) as { [K in TaskType]: ReturnType<typeof taskSetting> })
    .prefault({}),
  explain: (v) =>
    list(
      TASK_TYPE_IDS.map((k) => {
        const t = (v as Record<TaskType, { create: boolean; text: string }>)[k];
        // The job's wording is shown only when the hotel changed it.
        const worded = t.text !== TASK_TYPES[k].text ? `, worded "${t.text}"` : '';
        return t.create ? `${TASK_TYPES[k].title}: ${TASK_TYPES[k].does}${worded}.` : `${TASK_TYPES[k].title}: no job.`;
      }),
    ),
});
