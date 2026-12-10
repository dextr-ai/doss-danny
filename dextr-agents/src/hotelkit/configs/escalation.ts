import { z } from 'zod';
import { defineConfig, list } from './types.js';

const Action = z.enum(['take_message', 'transfer', 'refuse']);
const actionText = {
  take_message: 'Danny takes a message for the team',
  transfer: 'Danny offers to put the caller through to the team',
  refuse: 'Danny politely declines',
};

export const escalation = defineConfig({
  key: 'escalation',
  title: 'When Danny hands over to the team',
  description:
    'Group-booking threshold (more than N rooms, enforced by check_availability) and plain-language situations Danny must escalate (rendered into the prompt). Each with an action: take_message, transfer or refuse.',
  perRoom: false,
  schema: z
    .object({
      group_booking: z.strictObject({ rooms_over: z.number().int().positive(), action: Action }).optional(),
      situations: z.array(z.strictObject({ when: z.string(), action: Action })).default([]),
    })
    .prefault({}),
  explain: (v) => {
    // When and how a transfer happens, and the message when it can't, is the transfer setting's to say.
    const all = [...(v.group_booking ? [{ when: `Groups of more than ${v.group_booking.rooms_over} rooms`, action: v.group_booking.action }] : []), ...v.situations];
    return list(all.map((s) => `${s.when}: ${actionText[s.action]}.`)) || 'No escalation rules.';
  },
});

export const blocklist = defineConfig({
  key: 'blocklist',
  title: 'Blocked callers',
  description: 'Phone numbers (E.164) Danny won’t serve; the call is declined before pickup.',
  perRoom: false,
  schema: z.array(z.string()).default([]),
  explain: (v) => (v.length ? `${v.length} blocked number${v.length > 1 ? 's' : ''}.` : 'No blocked numbers.'),
});
