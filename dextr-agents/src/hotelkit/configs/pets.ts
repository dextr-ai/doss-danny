import { z } from 'zod';
import { defined, defineConfig, list, money, rooms, unitGroups } from './types.js';

const Fee = z.strictObject({ amount: z.number().nonnegative(), per: z.enum(['pet_per_night', 'pet_per_stay', 'stay']) });
const Rule = z.strictObject({ allowed: z.boolean(), max_per_room: z.number().int().nonnegative().optional(), fee: Fee.optional() });

const feeText = (f?: z.infer<typeof Fee>) =>
  !f || f.amount === 0 ? 'no pet fee' : `${money(f.amount)} ${{ pet_per_night: 'per pet per night', pet_per_stay: 'per pet per stay', stay: 'per stay' }[f.per]}`;
const ruleText = (r: Partial<z.infer<typeof Rule>>) =>
  r.allowed === false ? 'no pets' : `${r.max_per_room !== undefined ? `up to ${r.max_per_room} pet${r.max_per_room === 1 ? '' : 's'}` : 'pets welcome'}, ${feeText(r.fee)}`;

export const pets = defineConfig({
  key: 'pets',
  title: 'Pets',
  description:
    'Whether pets are allowed, how many per room, and the pet fee (per pet per night, per pet per stay, or per stay). Base rule plus per-room overrides; the first override listing a room wins. Enforced by check_availability (rooms that can’t take the pets aren’t offered) and priced into the stay. No pets section = no pets anywhere.',
  perRoom: true,
  schema: z.strictObject({
    base: Rule,
    overrides: z.array(Rule.partial().extend({ unit_groups: unitGroups, note: z.string().optional() })).default([]),
  }),
  explain: (v, ctx) =>
    list([...v.overrides.map((o) => `${rooms(o.unit_groups, ctx)}: ${ruleText({ ...v.base, ...defined(o) })}.`), `${v.overrides.length ? 'All other rooms' : 'All rooms'}: ${ruleText(v.base)}.`]),
});
