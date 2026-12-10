import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import * as rn from '../pms/resnexus.js';
import { addDays } from '../hotelkit/rules.js';
import { bookingStatement, ledgerBooking } from '../dextr-pms/store.js';
import { cancelBooking, modifyBooking } from '../dextr-pms/reservations.js';
import { openDb } from '../store.js';
import { dannyDbUrl } from '../paths.js';
import { hotelBundle, READ_EXTERNAL, WRITE_EXTERNAL } from './common.js';

// The ResNexus Availability Exchange API as MCP tools. Each tool takes a hotel folder name and uses
// that hotel's business id. Writes only work for hotels with pms.write_enabled (the sandbox), and
// modify/cancel keep Dextr's bookings ledger (what Danny's find_reservation reads) in step.
const ledger = () => openDb(dannyDbUrl());

const hotel = z.string().regex(/^[a-z0-9-]+$/).describe('Hotel folder name, e.g. resnexus-19175');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const creds = () => rn.credsFromEnv();

function resnexusHotel(slug: string) {
  const b = hotelBundle(slug);
  if (b.hotel.pms.provider !== 'resnexus') throw new Error(`${slug} doesn't use ResNexus`);
  return b;
}
function writableHotel(slug: string) {
  const b = resnexusHotel(slug);
  if (!b.hotel.pms.write_enabled) throw new Error(`${slug} has pms.write_enabled off: ResNexus writes are only allowed on sandbox hotels.`);
  return b;
}
const bid = (slug: string) => resnexusHotel(slug).hotel.pms.business_id;
const stripHtml = (v: unknown) => String(v).replace(/<[^>]+>/g, '').trim();

const read = <S extends z.ZodObject>(id: string, description: string, inputSchema: S, execute: (a: z.infer<S>) => Promise<unknown>) =>
  createTool({ id, description, inputSchema, execute: (a) => execute(a as z.infer<S>), ...READ_EXTERNAL });

export const resnexusTools = {
  get_property: read('get_property', 'The property as ResNexus has it: name, address, contact, check-in/out times.', z.object({ hotel }), async (a) => rn.getBusiness(creds(), bid(a.hotel))),

  get_policies: read('get_policies', 'Policy text configured in ResNexus (cancellation, pets, deposits…), HTML stripped.', z.object({ hotel }), async (a) => {
    const p = await rn.getPolicies(creds(), bid(a.hotel));
    return Object.fromEntries(Object.entries(p).filter(([, v]) => v).map(([k, v]) => [k, stripHtml(v).slice(0, 3000)]));
  }),

  get_room_types: read('get_room_types', 'Room types (unit groups): id, name, type, sleeps, number of units. Use the ids for per-room settings in rules.yaml and hotel.yaml rooms.', z.object({ hotel }), async (a) =>
    (await rn.getUnitGroups(creds(), bid(a.hotel))).map((g) => ({ id: g.unit_group_id, name: g.name, type: g.unit_type, sleeps: g.per_unit_capacity, units: g.number_of_units, description: stripHtml(g.description ?? '').slice(0, 500) })),
  ),

  get_units: read('get_units', 'Individual units (rooms/sites) with their unit group. Optional comma-separated unit ids.', z.object({ hotel, unit_ids: z.string().optional() }), async (a) => rn.getUnits(creds(), bid(a.hotel), a.unit_ids)),

  get_availability: read(
    'get_availability',
    'Room types available for a stay with full price (rate, taxes, fees, deposit ResNexus would charge). Departure is the check-out date.',
    z.object({ hotel, arrival: date, departure: date, adults: z.number().int().min(1), children: z.number().int().min(0).default(0) }),
    async (a) => rn.getAllAvailability(creds(), bid(a.hotel), a.arrival, addDays(a.departure, -1), a.adults, a.children),
  ),

  get_nightly_availability: read(
    'get_nightly_availability',
    'Units available per night for a date range (last_night inclusive), optionally for one unit or unit group.',
    z.object({ hotel, from: date, last_night: date, unit_id: z.string().optional(), unit_group_id: z.string().optional() }),
    async (a) => rn.getNightlyAvailability(creds(), { businessId: bid(a.hotel), from: a.from, lastNight: a.last_night, unitId: a.unit_id, unitGroupId: a.unit_group_id }),
  ),

  get_rates: read(
    'get_rates',
    'Nightly rates for a date range and party size, optionally for one unit or unit group.',
    z.object({ hotel, from: date, to: date, adults: z.number().int().min(1), children: z.number().int().min(0).default(0), unit_id: z.string().optional(), unit_group_id: z.string().optional() }),
    async (a) => rn.getRates(creds(), { businessId: bid(a.hotel), from: a.from, to: a.to, adults: a.adults, children: a.children, unitId: a.unit_id, unitGroupId: a.unit_group_id }),
  ),

  get_lowest_rate: read(
    'get_lowest_rate',
    'The lowest total price across room types for a stay.',
    z.object({ hotel, check_in: date, check_out: date, adults: z.number().int().min(1), children: z.number().int().min(0).default(0) }),
    async (a) => rn.getLowestRate(creds(), { businessId: bid(a.hotel), checkIn: a.check_in, checkOut: a.check_out, adults: a.adults, children: a.children }),
  ),

  get_calendar: read('get_calendar', 'Availability calendar blocks (price, units available, min stay) for a date range.', z.object({ hotel, from: date, to: date }), async (a) => rn.getCalendar(creds(), bid(a.hotel), a.from, a.to)),

  get_quote: read(
    'get_quote',
    'Exact quote for one room type and stay: base rate, taxes, fees, deposit.',
    z.object({ hotel, room_type_id: z.string(), check_in: date, check_out: date, adults: z.number().int().min(1), children: z.number().int().min(0).default(0) }),
    async (a) => rn.getQuote(creds(), bid(a.hotel), a.room_type_id, a.check_in, a.check_out, a.adults, a.children),
  ),

  get_booking_link: read('get_booking_link', 'The property’s online booking page URL.', z.object({ hotel }), async (a) => rn.getBookingLink(creds(), bid(a.hotel))),

  create_reservation: createTool({
    id: 'create_reservation',
    description: 'Create a reservation in ResNexus (sandbox hotels only). Returns the confirmation number and the external id needed to modify or cancel it.',
    inputSchema: z.object({
      hotel,
      room_type_id: z.string(),
      check_in: date,
      check_out: date,
      adults: z.number().int().min(1),
      children: z.number().int().min(0).default(0),
      first_name: z.string(),
      last_name: z.string(),
      phone: z.string(),
      email: z.string().optional(),
      notes: z.string().optional(),
    }),
    ...WRITE_EXTERNAL,
    execute: async (a) => {
      const b = writableHotel(a.hotel);
      const externalId = `dx${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.slice(0, 25);
      const res = await rn.addReservation(creds(), {
        business_id: b.hotel.pms.business_id,
        unit_group_id: a.room_type_id,
        check_in: a.check_in,
        check_out: a.check_out,
        num_adults: a.adults,
        num_children: a.children,
        customer: { first_name: a.first_name, last_name: a.last_name, phone_number: a.phone, email: a.email },
        external_id: externalId,
        notes_from_partner: a.notes ?? 'Created by DOSS (Dextr).',
      });
      const confirmation = String(res.reservation_id);
      const q = res.quote;
      await (await ledger()).execute(
        bookingStatement({
          hotel: a.hotel,
          externalId: externalId.toUpperCase(),
          confirmation,
          guestName: `${a.first_name} ${a.last_name}`,
          phone: a.phone,
          details: { room_type_id: a.room_type_id, room_name: b.hotel.rooms[a.room_type_id], arrival: a.check_in, departure: a.check_out, adults: a.adults, children: a.children, first_name: a.first_name, last_name: a.last_name, phone: a.phone, email: a.email, notes: a.notes, source: 'doss' },
          total: q ? Math.round((q.base_rate + q.taxes + q.fees) * 100) / 100 : 0,
        }),
      );
      return { confirmation, external_id: externalId.toUpperCase() };
    },
  }),

  modify_reservation: createTool({
    id: 'modify_reservation',
    description:
      'Change dates, room type or party size of a reservation Dextr created (sandbox hotels only), by its external id (from dextr_list_bookings). Anything not given stays as booked. Pet fees and discounts recorded for the old stay are flagged for staff to recheck.',
    inputSchema: z.object({
      hotel,
      external_id: z.string(),
      room_type_id: z.string().optional(),
      check_in: date.optional(),
      check_out: date.optional(),
      adults: z.number().int().min(1).optional(),
      children: z.number().int().min(0).optional(),
    }),
    ...WRITE_EXTERNAL,
    execute: async (a) => {
      const b = writableHotel(a.hotel);
      const db = await ledger();
      const booking = await ledgerBooking(db, a.hotel, a.external_id);
      if (!booking) return { modified: false, reason: 'No booking with that external id in Dextr’s ledger (only reservations Dextr made can be changed).' };
      const r = await modifyBooking(creds(), db, b, booking, { room_type_id: a.room_type_id, arrival: a.check_in, departure: a.check_out, adults: a.adults, children: a.children });
      return r.ok ? { modified: true, confirmation: r.confirmation, new_total: r.room_total, pet_fee: r.pet_fee, stay_discount: r.discount } : { modified: false, reason: r.reason };
    },
  }),

  cancel_reservation: createTool({
    id: 'cancel_reservation',
    description: 'Cancel a reservation Dextr created (sandbox hotels only), by its external id. Its pet fee and discount charges are waived in Dextr PMS.',
    inputSchema: z.object({ hotel, external_id: z.string() }),
    ...WRITE_EXTERNAL,
    execute: async (a) => {
      const b = writableHotel(a.hotel);
      const db = await ledger();
      const booking = await ledgerBooking(db, a.hotel, a.external_id);
      if (!booking) return { cancelled: false, reason: 'No booking with that external id in Dextr’s ledger (only reservations Dextr made can be cancelled).' };
      const r = await cancelBooking(creds(), db, b, booking);
      return r.ok ? { cancelled: true } : { cancelled: false, reason: r.reason };
    },
  }),
};
