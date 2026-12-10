import { z } from 'zod';
import * as R from '../../hotelkit/rules.js';
import * as rn from '../../pms/resnexus.js';
import { cancellationTerms, date, describePets, lodging, money2, nowTime, today, tool, type ToolCtx } from './kit.js';

// Rooms and prices. One room or several (each with its own party); other dates when the stay is full.

const RoomParty = z.object({
  adults: z.number().int().min(1),
  children: z.number().int().min(0).default(0),
  pets: z.number().int().min(0).default(0),
});
export type RoomParty = z.infer<typeof RoomParty>;

const dollars = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
/** What Danny says for a price, written here so the model never does the arithmetic. */
function priceText(ctx: ToolCtx, p: { base: number; total: number; petFee: number; nights: number }) {
  const night = money2(p.base / p.nights);
  const stay = `${p.nights} night${p.nights > 1 ? 's' : ''}`;
  const atProperty = ctx.bundle.rules.payments?.pet_fee !== 'link';
  const pets = p.petFee ? `, including the ${dollars(p.petFee)} pet fee${atProperty ? ' paid at the property' : ''}` : '';
  const total = `${dollars(p.total)} in total for ${stay}, with taxes and fees${pets}`;
  return ctx.bundle.rules.price_quoting?.style === 'base_plus_taxes'
    ? { price_to_say: `${dollars(night)} a night, plus taxes and fees`, total_to_say: total }
    : { price_to_say: total, total_to_say: total };
}

/** One room type priced for one party (or why it isn't offered). */
function priceOption(ctx: ToolCtx, g: rn.AvailableGroup, party: RoomParty, nights: number, stay: { arrival: string; code?: string }) {
  const { rules } = ctx.bundle;
  const id = String(g.unit_group_id);
  const pets = R.petPolicyFor(rules, id);
  const problem = R.petProblem(pets, party.pets);
  if (problem) return { problem: `${g.unit_group_name}: ${problem}` };
  const roomTotal = g.rate + g.taxes + g.fees;
  const petFee = R.petFee(pets, party.pets, nights);
  // Off the room rate, before tax: length of stay and/or a promotion (with its code), as the hotel combines them.
  const d = R.roomDiscount(rules, { today: today(ctx), arrival: stay.arrival, unitGroupId: id, nights, code: stay.code, rate: g.rate });
  const discount = money2(d.stay + d.promoAmount);
  const nightly = g.rate_for_date_list?.length ? g.rate_for_date_list.map((d) => d.Rate) : Array(nights).fill(g.rate / nights);
  // Deposit is on the room (after any discount); the pet fee is paid by link or at the property (setting `payments`).
  const deposit = R.depositFor(rules, id, { total: money2(roomTotal - discount), taxes: g.taxes, nightly }) ?? { amount: g.amountCharged, rule: 'property default' };
  return {
    option: {
      room_type_id: id,
      name: g.unit_group_name,
      units_available: g.number_of_units_available,
      nights,
      base_rate: money2(g.rate),
      taxes_and_fees: money2(g.taxes + g.fees),
      stay_discount: d.stayPct ? { percent: d.stayPct, amount: d.stay } : undefined,
      promotion: d.promo ? { name: d.promo.name, percent: d.promo.percent, code: d.promo.code, amount: d.promoAmount } : undefined,
      pet_fee: petFee || undefined,
      pet_fee_due_at_property: petFee && rules.payments?.pet_fee !== 'link' ? petFee : undefined,
      total: money2(roomTotal - discount + petFee),
      ...priceText(ctx, { base: money2(g.rate - discount), total: money2(roomTotal - discount + petFee), petFee, nights }),
      deposit_due_now: deposit.amount,
      deposit_rule: deposit.rule,
      cancellation: cancellationTerms(ctx.bundle, id),
    },
  };
}

export const availabilityTools = {
  get_rooms_info: tool({
    requires_pms: ['rooms_info'],
    description: 'Room types with how many they sleep, how many children, description and pet rules, plus today’s date at the hotel. No prices; use check_availability for prices.',
    schema: z.object({}),
    async run(ctx) {
      const groups = await rn.getUnitGroups(ctx.pms, ctx.bundle.hotel.pms.business_id);
      return {
        today: today(ctx),
        rooms: groups
          .filter((g) => lodging(ctx, g.unit_group_id))
          .map((g) => ({
            room_type_id: String(g.unit_group_id),
            name: ctx.bundle.hotel.rooms[String(g.unit_group_id)] ?? g.name,
            sleeps: g.per_unit_capacity,
            max_children: g.max_children,
            units: g.number_of_units,
            description: g.description.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 400),
            pets: describePets(R.petPolicyFor(ctx.bundle.rules, String(g.unit_group_id))),
          })),
      };
    },
  }),

  check_availability: tool({
    requires_pms: ['availability', 'quote', 'calendar', 'rooms_info'],
    description:
      'Which room types are free for a stay, priced in full (base rate, taxes and fees, any length-of-stay discount, pet fee, total, deposit due now, cancellation terms). For one room give adults/children/pets; for several rooms give `rooms`, one party per room. Applies the hotel’s minimum stay, closures, same-day cut-off, who-can-stay and group rules. When nothing fits, returns other dates nearby (`alternatives`).',
    schema: z.object({
      arrival: date.describe('Check-in date, YYYY-MM-DD'),
      departure: date.describe('Check-out date, YYYY-MM-DD'),
      adults: z.number().int().min(1).optional().describe('One room: number of adults'),
      children: z.number().int().min(0).default(0),
      pets: z.number().int().min(0).default(0).describe('Number of pets, 0 if none'),
      rooms: z.array(RoomParty).min(1).optional().describe('Several rooms: the party staying in each room'),
      promo_code: z.string().optional().describe('A promotion code the guest gave, if any'),
    }),
    async run(ctx, a) {
      const { rules, hotel } = ctx.bundle;
      const parties: RoomParty[] = a.rooms ?? (a.adults ? [{ adults: a.adults, children: a.children, pets: a.pets }] : []);
      if (!parties.length) return { available: false, reason: 'Ask how many adults (and children) are staying, per room if more than one room.' };
      const block = R.checkStay(rules, a.arrival, a.departure, today(ctx), nowTime(ctx));
      if (block?.code === 'min_stay' && block.action === 'refuse' && block.min_nights) {
        // Too short for this arrival day: say so, with the shortest stay that meets it, already checked.
        const departure = R.addDays(a.arrival, block.min_nights);
        const s = !R.checkStay(rules, a.arrival, departure, today(ctx), nowTime(ctx)) ? await search(ctx, a.arrival, departure, parties, a.promo_code).catch(() => null) : null;
        return {
          available: false,
          reason: block.message,
          longer_stay: s?.available ? { arrival: a.arrival, departure, nights: block.min_nights, rooms: roomNames(s.perRoom) } : undefined,
          note: s?.available ? 'Tell the guest the minimum for that arrival day and offer the longer_stay.' : 'Tell the guest the minimum for that arrival day; the longer stay isn’t available either, so offer other dates or take a message.',
        };
      }
      if (block) return { available: false, reason: block.message, action: block.action, cross_sell: block.cross_sell };
      const group = R.groupEscalation(rules, parties.length);
      if (group) return { available: false, escalate: group.action, reason: group.reason };
      for (const p of parties) {
        const problem = R.occupancyProblem(rules, p);
        if (problem) return { available: false, reason: `Not possible: ${problem}.` };
      }

      const nights = R.nightsBetween(a.arrival, a.departure);
      const { perRoom, notOffered, available } = await search(ctx, a.arrival, a.departure, parties, a.promo_code);
      const events = R.eventsBetween(rules, a.arrival, a.departure, true).map((e) => ({ name: e.name, date: e.date, description: e.description, price: e.price }));
      const other = available ? undefined : await otherDates(ctx, a.arrival, nights, parties);
      const alternatives = other?.alternatives;
      const longer_stay = other?.longer_stay;
      const common = { not_offered: notOffered.length ? [...new Set(notOffered)] : undefined, cross_sell_events: events.length ? events : undefined };
      if (parties.length === 1) {
        return {
          available,
          options: perRoom[0].options,
          ...common,
          longer_stay,
          alternatives,
          note: available ? undefined : NOTHING_FITS,
        };
      }
      return {
        available,
        rooms: perRoom,
        ...common,
        longer_stay,
        alternatives,
        note: available ? 'Pick one room type per room. The same room type for several rooms needs that many units_available.' : NOTHING_FITS,
      };
    },
  }),
};

/** Nearby dates with enough free rooms that fit the party, from one calendar search (alternative_dates setting). */
const NOTHING_FITS =
  'Nothing fits these dates and party. If there is a longer_stay, say these dates need a longer stay and offer it. Otherwise offer the alternatives (they are checked and bookable), or take a message.';

/** Searches the PMS for one stay and prices what fits each party. */
async function search(ctx: ToolCtx, arrival: string, departure: string, parties: RoomParty[], code?: string) {
  const { hotel } = ctx.bundle;
  const nights = R.nightsBetween(arrival, departure);
  const lastNight = R.addDays(departure, -1);
  const notOffered: string[] = [];
  // One ResNexus search per distinct party: it only returns room types that fit that party.
  const searched = new Map<string, rn.AvailableGroup[]>();
  for (const p of parties) {
    const k = `${p.adults}/${p.children}`;
    if (!searched.has(k)) searched.set(k, await rn.getAllAvailability(ctx.pms, hotel.pms.business_id, arrival, lastNight, p.adults, p.children));
  }
  const perRoom = parties.map((p, i) => {
    const options = searched
      .get(`${p.adults}/${p.children}`)!
      .filter((g) => lodging(ctx, g.unit_group_id))
      .flatMap((g) => {
        const r = priceOption(ctx, g, p, nights, { arrival, code });
        if (r.problem) notOffered.push(r.problem);
        return r.option ? [r.option] : [];
      })
      .sort((x, y) => x.total - y.total);
    return { room: i + 1, party: p, options };
  });
  return { perRoom, notOffered, available: perRoom.every((r) => r.options.length > 0) };
}

const roomNames = (perRoom: { options: { name: string }[] }[]) => [...new Set(perRoom.flatMap((r) => r.options.map((o) => o.name)))];

/**
 * When a stay doesn't fit: the same arrival with a night or two more (PMS rules such as "Friday arrivals need
 * two nights" aren't visible in its calendar), and other dates nearby. Every suggestion is checked with a real
 * search, so Danny only offers what can be booked.
 */
async function otherDates(ctx: ToolCtx, arrival: string, nights: number, parties: RoomParty[]) {
  const cfg = ctx.bundle.rules.alternative_dates ?? { enabled: true, within_days: 30, max_suggestions: 3 };
  if (!cfg.enabled) return undefined;
  const { hotel, rules } = ctx.bundle;
  const ok = (from: string, to: string) => from >= today(ctx) && !R.checkStay(rules, from, to, today(ctx), nowTime(ctx));
  const tryStay = async (from: string, to: string) => {
    if (!ok(from, to)) return null;
    const s = await search(ctx, from, to, parties).catch(() => null);
    return s?.available ? { arrival: from, departure: to, nights: R.nightsBetween(from, to), rooms: roomNames(s.perRoom) } : null;
  };
  const [calendars, groups] = await Promise.all([
    rn.getCalendar(ctx.pms, hotel.pms.business_id, arrival, R.addDays(arrival, cfg.within_days)).catch(() => []),
    rn.getUnitGroups(ctx.pms, hotel.pms.business_id).catch(() => []),
  ]);
  // Room types every party fits (by the PMS's capacity and the hotel's rules).
  const fits = groups
    .filter((g) => lodging(ctx, g.unit_group_id))
    .filter((g) => parties.every((p) => !R.occupancyProblem(rules, p, g) && !R.petProblem(R.petPolicyFor(rules, String(g.unit_group_id)), p.pets)))
    .map((g) => String(g.unit_group_id));
  const candidates = R.freeWindows(calendars, { from: arrival, days: cfg.within_days, nights, rooms: parties.length, groups: fits, limit: cfg.max_suggestions * 2 + 1 }).filter(
    (w) => w.arrival !== arrival,
  );
  // Checked in parallel: the longer stays and up to twice as many dates as Danny will offer.
  const [longer1, longer2, ...checked] = await Promise.all([
    tryStay(arrival, R.addDays(arrival, nights + 1)),
    tryStay(arrival, R.addDays(arrival, nights + 2)),
    ...candidates.slice(0, cfg.max_suggestions * 2).map((w) => tryStay(w.arrival, w.departure)),
  ]);
  const alternatives = checked.filter((x): x is NonNullable<typeof x> => !!x).slice(0, cfg.max_suggestions);
  return { longer_stay: longer1 ?? longer2 ?? undefined, alternatives: alternatives.length ? alternatives : undefined };
}
