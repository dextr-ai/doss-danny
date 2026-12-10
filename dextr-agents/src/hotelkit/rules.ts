import type { Rules } from './schema.js';

// Pure policy calculations. Inputs in, answers out; no PMS or file access.

const DAY = 86_400_000;
const toTime = (d: string) => Date.parse(`${d}T00:00:00Z`);
const money = (n: number) => Math.round(n * 100) / 100;

export function nightsBetween(arrival: string, departure: string): number {
  return Math.round((toTime(departure) - toTime(arrival)) / DAY);
}

export function addDays(date: string, days: number): string {
  return new Date(toTime(date) + days * DAY).toISOString().slice(0, 10);
}

/** Today's date (YYYY-MM-DD) in the hotel's time zone. */
export function todayIn(timezone: string, now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(now);
}

/** Current time of day (HH:MM, 24h) in the hotel's time zone. */
export function timeIn(timezone: string, now = new Date()): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
}

const listsGroup = (o: { unit_groups: string[] }, unitGroupId: string) => o.unit_groups.includes(String(unitGroupId));

// ---- pets ----

export type PetPolicy = { allowed: boolean; max_per_room?: number; fee?: { amount: number; per: 'pet_per_night' | 'pet_per_stay' | 'stay' } };

/** The pet rule for one room type: base merged with the first matching override. No config means no pets. */
export function petPolicyFor(rules: Rules, unitGroupId: string): PetPolicy {
  if (!rules.pets) return { allowed: false };
  const o = rules.pets.overrides.find((x) => listsGroup(x, unitGroupId));
  const { unit_groups: _u, note: _n, ...override } = o ?? { unit_groups: [] };
  return { ...rules.pets.base, ...Object.fromEntries(Object.entries(override).filter(([, v]) => v !== undefined)) };
}

export function petFee(policy: PetPolicy, pets: number, nights: number): number {
  if (!pets || !policy.fee) return 0;
  const { amount, per } = policy.fee;
  if (per === 'pet_per_night') return money(amount * pets * nights);
  if (per === 'pet_per_stay') return money(amount * pets);
  return money(amount);
}

/** Why this room can't take this many pets, or null if it can. */
export function petProblem(policy: PetPolicy, pets: number): string | null {
  if (!pets) return null;
  if (!policy.allowed) return 'pets not allowed in this room type';
  if (policy.max_per_room !== undefined && pets > policy.max_per_room) return `maximum ${policy.max_per_room} pets in this room type`;
  return null;
}

// ---- deposit ----

export type QuoteForDeposit = { total: number; taxes: number; nightly: number[]; pms_deposit?: number };

/** Deposit due at booking for a stay, from the hotel's tiers (per room type). Null means use the PMS amount. */
export function depositFor(rules: Rules, unitGroupId: string, quote: QuoteForDeposit): { amount: number; rule: string } | null {
  if (!rules.deposit) return null;
  const nights = quote.nightly.length;
  const tiers = rules.deposit.overrides.find((o) => listsGroup(o, unitGroupId))?.tiers ?? rules.deposit.tiers;
  const tier = tiers.find((t) => nights >= t.min_nights && (t.max_nights === undefined || nights <= t.max_nights));
  if (!tier || tier.type === 'pms_default') return null;
  const subtotal = quote.nightly.reduce((a, b) => a + b, 0);
  const taxRate = subtotal > 0 ? quote.taxes / subtotal : 0;
  switch (tier.type) {
    case 'first_night_plus_tax':
      return { amount: money(quote.nightly[0] * (1 + taxRate)), rule: 'first night plus tax' };
    case 'percentage':
      return { amount: money((quote.total * (tier.value ?? 0)) / 100), rule: `${tier.value}% of the total` };
    case 'flat':
      return { amount: money(tier.value ?? 0), rule: `flat $${tier.value}` };
    case 'full':
      return { amount: money(quote.total), rule: 'full payment' };
  }
}

// ---- cancellation ----

export function cancellationFor(rules: Rules, unitGroupId: string) {
  if (!rules.cancellation) return null;
  const o = rules.cancellation.overrides.find((x) => listsGroup(x, unitGroupId));
  const { unit_groups: _u, ...override } = o ?? { unit_groups: [] };
  return { ...rules.cancellation.base, ...Object.fromEntries(Object.entries(override).filter(([, v]) => v !== undefined)) };
}

// ---- stay checks ----

/** The longest minimum that applies to an arrival date (default, date ranges, weekdays), with what to do below it. */
export function minStayFor(rules: Rules, arrival: string): { nights: number; note?: string; action: 'refuse' | 'take_message' } {
  const m = rules.min_stay;
  const action = m?.below_minimum ?? 'refuse';
  const day = weekdayOf(arrival);
  const candidates = [
    { nights: m?.default_nights ?? 1, action },
    ...(m?.ranges ?? []).filter((r) => arrival >= r.from && arrival <= r.to).map((r) => ({ nights: r.nights, note: r.note, action: r.below_minimum ?? action })),
    ...(m?.weekdays ?? []).filter((w) => w.days.includes(day)).map((w) => ({ nights: w.nights, note: w.note, action: w.below_minimum ?? action })),
  ];
  return candidates.reduce((a, b) => (b.nights > a.nights ? b : a));
}

/** A closure that overlaps any night of the stay. */
export function closureFor(rules: Rules, arrival: string, departure: string) {
  const lastNight = addDays(departure, -1);
  return rules.closures.find((c) => arrival <= c.to && lastNight >= c.from) ?? null;
}

export type StayBlock = { code: 'past_date' | 'bad_dates' | 'closed' | 'min_stay' | 'beyond_window' | 'same_day'; message: string; action?: string; cross_sell?: unknown; min_nights?: number };

/**
 * Checks a requested stay against the hotel's rules. Returns the first blocking problem, or null.
 * `now` is the hotel's current time (HH:MM), for same-day cut-offs.
 */
export function checkStay(rules: Rules, arrival: string, departure: string, today: string, now = '00:00'): StayBlock | null {
  const nights = nightsBetween(arrival, departure);
  if (nights < 1) return { code: 'bad_dates', message: 'Check-out must be after check-in.' };
  if (arrival < today) return { code: 'past_date', message: `Check-in ${arrival} is in the past (today is ${today}).` };
  const sameDay = rules.same_day_booking;
  if (sameDay && arrival === today) {
    if (!sameDay.allowed) return { code: 'same_day', message: 'Same-day bookings aren’t available; arrivals must be booked at least a day ahead.', action: 'refuse' };
    if (sameDay.cutoff_time && now >= sameDay.cutoff_time) {
      return { code: 'same_day', message: `Same-day bookings close at ${sameDay.cutoff_time}.`, action: sameDay.after_cutoff };
    }
  }

  const closure = closureFor(rules, arrival, departure);
  if (closure) {
    return { code: 'closed', message: `The property is closed ${closure.from} to ${closure.to} (${closure.reason}).`, cross_sell: closure.cross_sell };
  }
  const min = minStayFor(rules, arrival);
  if (nights < min.nights) {
    return { code: 'min_stay', message: `Minimum stay for this arrival date is ${min.nights} nights${min.note ? ` (${min.note})` : ''}.`, action: min.action, min_nights: min.nights };
  }
  const window = rules.booking_window;
  if (window && nightsBetween(today, arrival) > window.max_days_ahead) {
    return { code: 'beyond_window', message: `Bookings open ${window.max_days_ahead} days ahead.`, action: window.beyond };
  }
  return null;
}

/** The length-of-stay discount (percent off the room total) for a stay, from the first matching rule. */
export function stayDiscount(rules: Rules, unitGroupId: string, nights: number): number | null {
  const rule = rules.length_of_stay_discount?.rules.find(
    (r) => nights >= r.min_nights && (r.max_nights === undefined || nights <= r.max_nights) && (!r.unit_groups || r.unit_groups.includes(String(unitGroupId))),
  );
  return rule ? rule.percent : null;
}

export function groupEscalation(rules: Rules, rooms: number) {
  const g = rules.escalation.group_booking;
  return g && rooms > g.rooms_over ? { action: g.action, reason: `Group booking of ${rooms} rooms (more than ${g.rooms_over}).` } : null;
}

/** Events on any day of the stay (or on the given range), optionally only those marked for cross-sell. */
export function eventsBetween(rules: Rules, from: string, to: string, crossSellOnly = false) {
  return rules.events.filter((e) => e.date <= to && (e.end_date ?? e.date) >= from && (!crossSellOnly || e.cross_sell));
}

const digits = (p: string) => p.replace(/\D/g, '').slice(-10);
export function isBlocked(rules: Rules, phone: string | undefined): boolean {
  return !!phone && rules.blocklist.some((b) => digits(b) === digits(phone));
}

// ---- cancellation terms by days before arrival ----

export type CancellationTerms = { outcome: 'refund' | 'credit' | 'none'; fee: number; days_before: number };

/** What a guest gets back if they cancel `daysBefore` days before arrival (tiers if set, else deadline + fee). */
export function cancellationTermsFor(rules: Rules, unitGroupId: string, daysBefore: number): CancellationTerms | null {
  const c = rules.cancellation;
  if (!c) return null;
  if (c.tiers?.length) {
    // After arrival (daysBefore < 0) no tier applies: nothing back.
    const tier = [...c.tiers].sort((a, b) => b.min_days_before - a.min_days_before).find((t) => daysBefore >= t.min_days_before);
    return tier ? { outcome: tier.outcome, fee: tier.fee ?? 0, days_before: daysBefore } : { outcome: 'none', fee: 0, days_before: daysBefore };
  }
  const r = cancellationFor(rules, unitGroupId)!;
  return daysBefore >= r.deadline_days ? { outcome: 'refund', fee: r.fee ?? 0, days_before: daysBefore } : { outcome: 'none', fee: 0, days_before: daysBefore };
}

// ---- who can stay ----

export type Party = { adults: number; children: number; child_ages?: number[] };
export type RoomCapacity = { per_unit_capacity?: number; max_children?: number };

/** Why this party can't stay in one room of this type (hotel rules + PMS capacity), or null if it can. */
export function occupancyProblem(rules: Rules, party: Party, capacity: RoomCapacity = {}): string | null {
  const o = rules.occupancy;
  if (o && !o.children_allowed && party.children > 0) return `children aren’t allowed${o.child_age_max !== undefined ? ` (${o.child_age_max} and under)` : ''}`;
  if (o?.max_adults_per_room && party.adults > o.max_adults_per_room) return `at most ${o.max_adults_per_room} adults per room`;
  const guests = party.adults + party.children;
  if (o?.max_guests_per_room && guests > o.max_guests_per_room) return `at most ${o.max_guests_per_room} guests per room`;
  if (capacity.per_unit_capacity && guests > capacity.per_unit_capacity) return `sleeps ${capacity.per_unit_capacity}`;
  if (capacity.max_children !== undefined && party.children > capacity.max_children) return capacity.max_children ? `at most ${capacity.max_children} children` : 'no children in this room type';
  return null;
}

// ---- finding and changing bookings ----

export type LookupMethod = 'caller_id' | 'last4' | 'confirmation';
const LOOKUP_DEFAULT = { methods: ['caller_id', 'last4', 'confirmation'] as LookupMethod[], verify_last_name: 'unless_caller_id' as const };

/** Whether this way of finding a booking is allowed, and whether the guest must also give the last name. */
export function lookupPolicy(rules: Rules, method: LookupMethod): { allowed: boolean; needs_last_name: boolean } {
  const l = rules.reservation_lookup ?? LOOKUP_DEFAULT;
  const needs = l.verify_last_name === 'always' || (l.verify_last_name === 'unless_caller_id' && method !== 'caller_id');
  return { allowed: l.methods.includes(method), needs_last_name: needs };
}

/** Whether Danny makes this change itself or takes a message, given days before arrival. */
export function changeMode(rules: Rules, kind: 'modify' | 'cancel', daysBefore: number): 'self_service' | 'take_message' {
  const c = rules.reservation_changes;
  if (!c || c[kind] !== 'self_service') return 'take_message';
  const min = kind === 'modify' ? c.modify_min_days_before : c.cancel_min_days_before;
  return min !== undefined && daysBefore < min ? 'take_message' : 'self_service';
}

// ---- live transfer ----

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
/** Weekday (mon…sun) of a YYYY-MM-DD date. */
export const weekdayOf = (date: string) => WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()];

export type TransferDecision = { transfer: true; phone: string; name?: string } | { transfer: false; reason: string };

/** Whether to put the caller through now (hotel-local date and HH:MM), and to which number. */
export function transferDecision(rules: Rules, situation: string, today: string, now: string): TransferDecision {
  const t = rules.transfer;
  if (!t || !t.enabled) return { transfer: false, reason: 'live transfer is off' };
  if (!t.situations.some((s) => s.id === situation)) return { transfer: false, reason: `transfers aren’t set up for "${situation}"` };
  // Blackout dates, like days and dates, belong to the evening an overnight window starts.
  const on = (r: (typeof t.rules)[number], date: string) => !t.blackout_dates.includes(date) && (!r.dates || r.dates.includes(date)) && (!r.days || r.days.includes(weekdayOf(date)));
  // A window that ends before it starts (22:00–06:00) runs overnight: its days and dates are the evening it starts.
  const yesterday = addDays(today, -1);
  const rule = t.rules.find((r) =>
    r.start < r.end ? on(r, today) && now >= r.start && now < r.end : (on(r, today) && now >= r.start) || (on(r, yesterday) && now < r.end),
  );
  if (rule) return rule.name ? { transfer: true, phone: rule.phone, name: rule.name } : { transfer: true, phone: rule.phone };
  return { transfer: false, reason: t.blackout_dates.includes(today) ? 'no transfers today' : 'nobody is available to take a transfer right now' };
}

// ---- promotions ----

/** Promotions running today, with the discount tier that applies now. */
export function activePromotions(rules: Rules, today: string) {
  return rules.promotions
    .filter((p) => p.from <= today && today <= p.to)
    .map((p) => {
      const tier = p.tiers ? [...p.tiers].sort((a, b) => a.until.localeCompare(b.until)).find((x) => today <= x.until) : undefined;
      return { ...p, current: tier ? { percent: tier.percent, code: tier.code ?? p.code, until: tier.until } : p.percent ? { percent: p.percent, code: p.code, until: p.to } : undefined };
    });
}

// ---- other dates when a stay isn't available ----

export type CalendarGroup = { unit_group_id: number | string; data: { start_date: string; end_date: string; available_units: number }[] };

/**
 * The first few windows of `nights` consecutive nights, starting on or after `from` within `days`, when
 * at least `rooms` units of one of the eligible room types are free every night.
 */
export function freeWindows(calendars: CalendarGroup[], q: { from: string; days: number; nights: number; rooms: number; groups: string[]; limit?: number }) {
  const free = new Map<string, Map<string, number>>(); // group -> night -> units
  for (const g of calendars) {
    const id = String(g.unit_group_id);
    if (!q.groups.includes(id)) continue;
    const nights = new Map<string, number>();
    for (const b of g.data) for (let d = b.start_date; d <= b.end_date; d = addDays(d, 1)) nights.set(d, b.available_units);
    free.set(id, nights);
  }
  const out: { arrival: string; departure: string; room_type_ids: string[] }[] = [];
  for (let i = 0; i + q.nights <= q.days && out.length < (q.limit ?? 3); i++) {
    const arrival = addDays(q.from, i);
    const stay = Array.from({ length: q.nights }, (_, k) => addDays(arrival, k));
    const ids = [...free].filter(([, n]) => stay.every((d) => (n.get(d) ?? 0) >= q.rooms)).map(([id]) => id);
    if (ids.length) out.push({ arrival, departure: addDays(arrival, q.nights), room_type_ids: ids });
  }
  return out;
}

// ---- stock for things sold from the catalog ----

export type StockPool = { ids: string[]; capacity: number | null; per: 'total' | 'night' };
/**
 * What an item's stock counts against. Seats for an event share the event's capacity across every item for it
 * (adult and child tickets draw from the same seats); anything else has its own inventory.
 */
export function stockPool(rules: Rules, item: { id: string; kind: string; event_id?: string; inventory: number | null; inventory_per: 'total' | 'night' }): StockPool {
  const event = item.kind === 'event_seat' && item.event_id ? rules.events.find((e) => e.id === item.event_id) : undefined;
  if (event && event.capacity !== null) {
    const ids = rules.catalog.items.filter((i) => i.kind === 'event_seat' && i.event_id === event.id).map((i) => i.id);
    return { ids: ids.length ? ids : [item.id], capacity: event.capacity, per: 'total' };
  }
  return { ids: [item.id], capacity: item.inventory, per: item.inventory_per };
}

// ---- promotion discounts on rooms ----

export type RoomPromo = { id: string; name: string; percent: number; code?: string; stack: boolean };
/**
 * A promotion that takes a discount off this room booking: running today, for rooms, for this room type and
 * arrival, and (if it has a code) the guest gave that code. The biggest one wins.
 */
export function roomPromotion(rules: Rules, q: { today: string; arrival: string; unitGroupId: string; code?: string }): RoomPromo | null {
  const given = q.code?.trim().toUpperCase();
  const fits = activePromotions(rules, q.today).filter(
    (p) =>
      p.current &&
      p.applies_to?.includes('rooms') &&
      (!p.unit_groups || p.unit_groups.map(String).includes(q.unitGroupId)) &&
      (!p.arrival_from || q.arrival >= p.arrival_from) &&
      (!p.arrival_to || q.arrival <= p.arrival_to) &&
      (!p.current.code || p.current.code.toUpperCase() === given),
  );
  const best = fits.sort((a, b) => b.current!.percent - a.current!.percent)[0];
  return best ? { id: best.id, name: best.name, percent: best.current!.percent, code: best.current!.code, stack: best.with_stay_discount === 'both' } : null;
}

/** The discount off the room rate (before tax): length of stay and/or a promotion, as the hotel combines them. */
export function roomDiscount(rules: Rules, q: { today: string; arrival: string; unitGroupId: string; nights: number; code?: string; rate: number }) {
  const stayPct = stayDiscount(rules, q.unitGroupId, q.nights) ?? 0;
  const promo = roomPromotion(rules, q);
  const promoPct = promo?.percent ?? 0;
  const round = (n: number) => Math.round(n * 100) / 100;
  if (promo && promo.stack) return { stayPct, promo, stay: round((q.rate * stayPct) / 100), promoAmount: round((q.rate * promoPct) / 100) };
  // Best only: the bigger discount applies.
  return promoPct > stayPct ? { stayPct: 0, promo, stay: 0, promoAmount: round((q.rate * promoPct) / 100) } : { stayPct, promo: null, stay: round((q.rate * stayPct) / 100), promoAmount: 0 };
}
