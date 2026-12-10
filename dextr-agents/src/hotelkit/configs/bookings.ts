import { z } from 'zod';
import { defineConfig, list } from './types.js';

// Who can stay, and how guests find, change and cancel bookings Danny made.

export const occupancy = defineConfig({
  key: 'occupancy',
  title: 'Who can stay',
  description:
    'Whether children are allowed, up to what age a guest counts as a child, and limits per room on adults and total guests (on top of each room’s capacity in the PMS). Enforced by check_availability and create_reservation; rooms over a limit aren’t offered, and more guests need more rooms.',
  perRoom: false,
  schema: z.strictObject({
    children_allowed: z.boolean().default(true),
    child_age_max: z.number().int().nonnegative().optional(), // this age and under counts as a child
    max_adults_per_room: z.number().int().positive().optional(),
    max_guests_per_room: z.number().int().positive().optional(),
  }),
  explain: (v) =>
    list([
      v.children_allowed ? `Children welcome${v.child_age_max !== undefined ? ` (${v.child_age_max} and under count as children)` : ''}.` : `No children${v.child_age_max !== undefined ? ` (${v.child_age_max} and under)` : ''}.`,
      ...(v.max_adults_per_room ? [`At most ${v.max_adults_per_room} adults per room.`] : []),
      ...(v.max_guests_per_room ? [`At most ${v.max_guests_per_room} guests per room; bigger parties book more rooms.`] : []),
    ]),
});

const METHOD_TEXT = { caller_id: "the number they're calling from", last4: 'the last 4 digits of the phone number on the booking', confirmation: 'their confirmation number' };

export const reservation_lookup = defineConfig({
  key: 'reservation_lookup',
  title: 'Finding a guest’s booking',
  description:
    'How Danny finds a booking it made: by the caller’s number (caller_id), the last 4 digits of the phone number on the booking (last4), or the confirmation number; and when the guest must also give the last name on the booking (always, unless matched by caller ID, or never). Enforced by find_reservation, modify_reservation and cancel_reservation.',
  perRoom: false,
  schema: z.strictObject({
    methods: z.array(z.enum(['caller_id', 'last4', 'confirmation'])).min(1).default(['caller_id', 'last4', 'confirmation']),
    verify_last_name: z.enum(['always', 'unless_caller_id', 'never']).default('unless_caller_id'),
  }),
  explain: (v) =>
    list([
      `Danny finds a guest's booking by ${v.methods.map((m) => METHOD_TEXT[m]).join(', or ')}.`,
      { always: 'The guest must also give the last name on the booking.', unless_caller_id: 'Unless they call from the number on the booking, the guest must also give the last name on it.', never: 'No last name is needed.' }[v.verify_last_name],
    ]),
});

const CHANGE = z.enum(['self_service', 'take_message']);
export const reservation_changes = defineConfig({
  key: 'reservation_changes',
  title: 'Changing and cancelling bookings',
  description:
    'Whether Danny changes (dates, guests) and cancels bookings it made itself, or takes a message for the team; optionally only up to some days before arrival (closer than that: a message). Cancelling still follows the cancellation setting’s terms, which Danny explains first.',
  perRoom: false,
  schema: z.strictObject({
    modify: CHANGE.default('take_message'),
    cancel: CHANGE.default('take_message'),
    modify_min_days_before: z.number().int().nonnegative().optional(),
    cancel_min_days_before: z.number().int().nonnegative().optional(),
  }),
  explain: (v) =>
    list([
      v.modify === 'self_service'
        ? `Danny changes the dates, guests or room of a booking himself${v.modify_min_days_before ? ` up to ${v.modify_min_days_before} days before arrival; closer to arrival he takes a message for the team` : ''}.`
        : 'Changes to a booking: Danny takes a message for the team.',
      v.cancel === 'self_service'
        ? `Danny cancels bookings himself, after explaining the cancellation terms${v.cancel_min_days_before ? `, up to ${v.cancel_min_days_before} days before arrival; closer to arrival he takes a message for the team` : ''}.`
        : 'Cancellations: Danny explains the terms and takes a message for the team.',
    ]),
});

export const alternative_dates = defineConfig({
  key: 'alternative_dates',
  title: 'Suggesting other dates',
  description:
    'When a stay is full, whether check_availability suggests other dates nearby: how many days after the requested arrival to look, and how many suggestions. Without this setting: on, 30 days, 3 suggestions.',
  perRoom: false,
  schema: z.strictObject({
    enabled: z.boolean().default(true),
    within_days: z.number().int().positive().max(90).default(30),
    max_suggestions: z.number().int().positive().max(10).default(3),
  }),
  explain: (v) => (v.enabled ? `When the dates a guest asks for are full, Danny suggests up to ${v.max_suggestions} other dates within ${v.within_days} days of the requested arrival.` : "Danny doesn't suggest other dates."),
});
