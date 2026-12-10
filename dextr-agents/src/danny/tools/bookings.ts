import { z } from 'zod';
import * as R from '../../hotelkit/rules.js';
import * as rn from '../../pms/resnexus.js';
import * as pms from '../../dextr-pms/store.js';
import { cancelBooking, modifyBooking } from '../../dextr-pms/reservations.js';
import { taskStatement } from '../../dextr-pms/tasks.js';
import { sendPaymentLink, type LinkSent } from './payments.js';
import { sendSms } from '../../sms.js';
import { date, fill, money2, nowTime, roomName, today, tool, type ToolCtx } from './kit.js';

// Making, finding, changing and cancelling bookings. Who may find or change one, and whether Danny changes
// or cancels itself, come from the hotel's reservation_lookup / reservation_changes / cancellation settings.

const BookedRoom = z.object({
  room_type_id: z.string().describe('room_type_id from check_availability'),
  adults: z.number().int().min(1),
  children: z.number().int().min(0).default(0),
  pets: z.number().int().min(0).default(0),
});

// How the caller identifies their booking (asked in the order the hotel allows).
const Identify = {
  method: z.enum(['caller_id', 'last4', 'confirmation']).describe('caller_id: the number they are calling from; last4: last 4 digits of the number on the booking; confirmation: their confirmation number'),
  last4: z.string().regex(/^\d{4}$/).optional().describe('For last4'),
  confirmation: z.string().optional().describe('For confirmation'),
  last_name: z.string().optional().describe('Last name on the booking, if the hotel asks for it'),
};
type IdentifyArgs = { method: R.LookupMethod; last4?: string; confirmation?: string; last_name?: string };

/** Bookings the caller may see, by the hotel's lookup rules. */
async function identify(ctx: ToolCtx, a: IdentifyArgs): Promise<{ ok: true; bookings: pms.LedgerBooking[] } | { ok: false; result: Record<string, unknown> }> {
  const policy = R.lookupPolicy(ctx.bundle.rules, a.method);
  if (!policy.allowed) {
    const allowed = (['caller_id', 'last4', 'confirmation'] as const).filter((m) => R.lookupPolicy(ctx.bundle.rules, m).allowed);
    return { ok: false, result: { found: false, reason: `This hotel doesn’t find bookings that way. Use: ${allowed.join(', ')}.` } };
  }
  if (policy.needs_last_name && !a.last_name?.trim()) return { ok: false, result: { found: false, needs: 'last_name', reason: 'Ask for the last name on the booking first.' } };
  const lookup: pms.BookingLookup =
    a.method === 'caller_id' ? { method: 'caller_id', callerPhone: ctx.callerPhone } : a.method === 'last4' ? { method: 'last4', last4: a.last4 ?? '' } : { method: 'confirmation', confirmation: a.confirmation ?? '' };
  const bookings = await pms.findBookings(ctx.db, ctx.bundle.hotel.slug, lookup, policy.needs_last_name ? { lastName: a.last_name } : {});
  return { ok: true, bookings };
}

/** What Danny may say about a booking. */
const view = (b: pms.LedgerBooking, group: pms.LedgerBooking[] = []) => ({
  confirmation: b.confirmation,
  status: b.status,
  note: b.status === 'orphaned' ? ORPHANED : undefined,
  guest_name: b.guest_name,
  arrival: b.arrival,
  departure: b.departure,
  room: b.room,
  adults: b.adults,
  children: b.children,
  pets: b.pets,
  total: b.total,
  other_rooms_in_this_booking: group.length ? group.map((g) => g.confirmation) : undefined,
});

const NOT_FOUND = { found: false, reason: 'No booking matches. Follow the hotel’s instructions for bookings you can’t find.' };

/** The booking with this confirmation among the ones the caller may see. */
async function ownBooking(ctx: ToolCtx, a: IdentifyArgs & { booking: string }) {
  const found = await identify(ctx, a);
  if (!found.ok) return found;
  const booking = found.bookings.find((b) => b.confirmation === a.booking.trim());
  if (booking?.status === 'orphaned') return { ok: false as const, result: { found: true, action: 'take_message', reason: ORPHANED } };
  return booking ? { ok: true as const, booking } : { ok: false as const, result: NOT_FOUND };
}

const daysBefore = (ctx: ToolCtx, arrival: string) => R.nightsBetween(today(ctx), arrival);
const ORPHANED = 'Part of a booking that didn’t complete; the team is sorting it out. Take a message so they call the guest back.';
const STARTED = 'This stay has already started, so the team handles changes to it. Take a message with what the guest wants.';

export const bookingTools = {
  create_reservation: tool({
    requires_pms: ['create_reservation', 'quote'],
    description:
      'Book one or more rooms from check_availability: one entry in `rooms` per room, with its party. Only call after the guest confirmed the rooms, dates, guests, pets and total. Several rooms are booked together: if one fails, none are kept.',
    schema: z.object({
      rooms: z.array(BookedRoom).min(1),
      arrival: date,
      departure: date,
      first_name: z.string(),
      last_name: z.string(),
      phone: z.string().describe('Guest mobile number'),
      email: z.string().optional(),
      special_requests: z.string().optional(),
      promo_code: z.string().optional().describe('The promotion code the guest gave, if any (as used in check_availability)'),
    }),
    async run(ctx, a) {
      const { hotel, rules } = ctx.bundle;
      if (!hotel.pms.write_enabled) return { booked: false, action: 'take_message', reason: 'Booking by phone isn’t switched on for this hotel yet.' };
      const block = R.checkStay(rules, a.arrival, a.departure, today(ctx), nowTime(ctx));
      if (block) return { booked: false, reason: block.message, action: block.action };
      const group = R.groupEscalation(rules, a.rooms.length);
      if (group) return { booked: false, action: group.action, reason: group.reason };
      for (const r of a.rooms) {
        const problem = R.occupancyProblem(rules, r) ?? R.petProblem(R.petPolicyFor(rules, r.room_type_id), r.pets);
        if (problem) return { booked: false, reason: `${roomName(ctx, r.room_type_id) ?? r.room_type_id}: ${problem}.` };
      }

      // Quote every room first; book nothing unless all are still free.
      const nights = R.nightsBetween(a.arrival, a.departure);
      const quoted = [];
      for (const r of a.rooms) {
        const quote = await rn.getQuote(ctx.pms, hotel.pms.business_id, r.room_type_id, a.arrival, a.departure, r.adults, r.children).catch(() => null);
        if (!quote || quote.available !== 'Y') return { booked: false, reason: `${roomName(ctx, r.room_type_id) ?? 'That room'} was just taken or doesn’t fit that party. Check availability again.` };
        const pets = R.petPolicyFor(rules, r.room_type_id);
        const petFee = R.petFee(pets, r.pets, nights);
        const d = R.roomDiscount(rules, { today: today(ctx), arrival: a.arrival, unitGroupId: r.room_type_id, nights, code: a.promo_code, rate: quote.base_rate });
        const discountPct = d.stayPct || null;
        const discount = money2(d.stay + d.promoAmount);
        const promo = d.promo ? { ...d.promo, amount: d.promoAmount } : null;
        const nightly = quote.rate_for_date_list?.length ? quote.rate_for_date_list.map((d) => d.Rate) : Array(nights).fill(quote.base_rate / nights);
        const deposit = R.depositFor(rules, r.room_type_id, { total: money2(quote.base_rate + quote.taxes + quote.fees - discount), taxes: quote.taxes, nightly })?.amount ?? quote.amountCharged;
        quoted.push({ ...r, quote, petFee, discountPct, stayAmount: d.stay, promo, discount, deposit, total: money2(quote.base_rate + quote.taxes + quote.fees - discount + petFee) });
      }

      const groupId = a.rooms.length > 1 ? `g${Date.now().toString(36)}` : undefined;
      const made: { externalId: string; confirmation: string; room: (typeof quoted)[number]; notes: string }[] = [];
      for (const [i, r] of quoted.entries()) {
        // ResNexus can't take pet fees or discounts: they go in the notes, and Dextr PMS records them.
        const notes = [
          hotel.messages.partner_note,
          groupId ? `Room ${i + 1} of ${quoted.length} booked together (${groupId}).` : '',
          r.pets ? `Pets: ${r.pets}. Pet fee to collect at property = $${r.petFee}.` : '',
          r.stayAmount ? `Length-of-stay discount ${r.discountPct}% = -$${r.stayAmount} (settled by Dextr).` : '',
          r.promo ? `${r.promo.name}${r.promo.code ? ` (code ${r.promo.code})` : ''} ${r.promo.percent}% = -$${r.promo.amount} (settled by Dextr).` : '',
          a.special_requests ? `Special requests: ${a.special_requests}` : '',
        ]
          .filter(Boolean)
          .join(' ');
        const externalId = `dx${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.slice(0, 25);
        try {
          const res = await rn.addReservation(ctx.pms, {
            business_id: hotel.pms.business_id,
            unit_group_id: r.room_type_id,
            check_in: a.arrival,
            check_out: a.departure,
            num_adults: r.adults,
            num_children: r.children,
            customer: { first_name: a.first_name, last_name: a.last_name, phone_number: a.phone, email: a.email },
            external_id: externalId,
            notes_from_partner: notes,
          });
          made.push({ externalId, confirmation: String(res.reservation_id), room: r, notes });
        } catch (e) {
          console.error(`[danny] booking room ${i + 1} of ${quoted.length} failed`, e);
          // ResNexus answered with an error: that room wasn't made. Anything else (a timeout, a dropped
          // connection) may have made it, so it's undone along with the rooms already booked.
          const rejected = rn.isRejection(e);
          const undo = rejected ? made : [...made, { externalId, confirmation: '', room: r, notes }];
          const leftover: typeof made = [];
          let unsure = false;
          for (const m of undo) {
            const gone = await rn.cancelReservation(ctx.pms, hotel.pms.business_id, m.externalId).then(() => true, (err) => (m.confirmation ? false : rn.isRejection(err) ? 'absent' : 'unknown'));
            if (gone === false) leftover.push(m);
            if (gone === 'unknown') unsure = true; // couldn't reach ResNexus to check the room that failed
          }
          // Rooms that couldn't be undone go in the ledger, so the team (and find/cancel) can reach them.
          if (leftover.length)
            await ctx.db
              .batch(leftover.map((m) => pms.bookingStatement({ hotel: hotel.slug, callId: ctx.callId, externalId: m.externalId, confirmation: m.confirmation, guestName: `${a.first_name} ${a.last_name}`, phone: a.phone, details: { ...a, rooms: undefined, room_type_id: m.room.room_type_id, room_name: roomName(ctx, m.room.room_type_id), adults: m.room.adults, children: m.room.children, pets: m.room.pets, notes: m.notes }, callerPhone: ctx.callerPhone, total: m.room.total, groupId, status: 'orphaned' })), 'write')
              .catch((err) => console.error('[danny] orphaned rooms not recorded:', err));
          if (leftover.length) return { booked: false, action: 'take_message', reason: `Only part of the booking went through and couldn’t be undone (${leftover.map((m) => m.confirmation).join(', ')}). Take a message so the team fixes it.` };
          if (unsure) return { booked: false, action: 'take_message', reason: 'The booking system didn’t answer, so it’s not clear whether the booking went through. Don’t try again: take a message so the team checks and confirms with the guest.' };
          return { booked: false, reason: 'The booking didn’t go through. Nothing was booked. Offer to try again or take a message.' };
        }
      }

      // The reservations exist in the PMS now: a ledger problem is logged, never reported as a failed booking.
      await ctx.db
        .batch(
          made.flatMap((m) => [
            pms.bookingStatement({
              hotel: hotel.slug,
              callId: ctx.callId,
              externalId: m.externalId,
              confirmation: m.confirmation,
              guestName: `${a.first_name} ${a.last_name}`,
              phone: a.phone,
              details: { ...a, rooms: undefined, room_type_id: m.room.room_type_id, room_name: roomName(ctx, m.room.room_type_id), adults: m.room.adults, children: m.room.children, pets: m.room.pets, notes: m.notes },
              callerPhone: ctx.callerPhone,
              total: m.room.total,
              groupId,
            }),
            ...(m.room.petFee ? [pms.chargeStatement({ hotel: hotel.slug, externalId: m.externalId, confirmation: m.confirmation, type: 'pet_fee', amount: m.room.petFee, notes: `${m.room.pets} pet(s)` })] : []),
            ...(m.room.stayAmount ? [pms.chargeStatement({ hotel: hotel.slug, externalId: m.externalId, confirmation: m.confirmation, type: 'stay_discount', amount: -m.room.stayAmount, notes: `${m.room.discountPct}% for ${nights} nights` })] : []),
            ...(m.room.promo ? [pms.chargeStatement({ hotel: hotel.slug, externalId: m.externalId, confirmation: m.confirmation, type: 'promo_discount', amount: -m.room.promo.amount, notes: `${m.room.promo.name} ${m.room.promo.percent}%` })] : []),
            // ResNexus can't take pet fees or discounts by API: jobs for the team to add them by hand.
            ...[
              m.room.petFee ? taskStatement(rules, { hotel: hotel.slug, type: 'pet_fee', externalId: m.externalId, values: { confirmation: m.confirmation, amount: m.room.petFee, pets: m.room.pets, nights, guest: `${a.first_name} ${a.last_name}` } }) : null,
              m.room.stayAmount ? taskStatement(rules, { hotel: hotel.slug, type: 'stay_discount', externalId: m.externalId, values: { confirmation: m.confirmation, amount: m.room.stayAmount, percent: m.room.discountPct ?? undefined, nights, guest: `${a.first_name} ${a.last_name}` } }) : null,
              m.room.promo ? taskStatement(rules, { hotel: hotel.slug, type: 'promo_discount', externalId: m.externalId, values: { confirmation: m.confirmation, amount: m.room.promo.amount, percent: m.room.promo.percent, item: m.room.promo.code ? `${m.room.promo.name} (${m.room.promo.code})` : m.room.promo.name, nights, guest: `${a.first_name} ${a.last_name}` } }) : null,
            ].filter((x) => x !== null),
          ]),
          'write',
        )
        .catch((e) => console.error(`[danny] booking ${made.map((m) => m.confirmation).join(',')} made but not recorded in the ledger:`, e));

      const guests = (n: number, word: string) => (n ? `${n} ${word}${n > 1 ? 's' : ''}` : '');
      const adults = a.rooms.reduce((s, r) => s + r.adults, 0);
      const children = a.rooms.reduce((s, r) => s + r.children, 0);
      const pets = a.rooms.reduce((s, r) => s + r.pets, 0);
      const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
      const confirmationText = fill(hotel.messages.booking_sms, {
        hotel: hotel.name,
        confirmations: made.map((m) => `#${m.confirmation}`).join(', '),
        arrival: day(a.arrival),
        departure: day(a.departure),
        guests: [guests(adults, 'adult'), guests(children, 'child').replace('childs', 'children'), guests(pets, 'pet')].filter(Boolean).join(', '),
      });
      // Deposit and/or pet fee by payment link, if the hotel takes them that way (setting `payments`).
      const p = rules.payments;
      let payment: LinkSent | undefined;
      if (p && (p.deposit === 'link' || p.pet_fee === 'link')) {
        const items = made.flatMap((m) => {
          const room = roomName(ctx, m.room.room_type_id) ?? 'Room';
          return [
            p.deposit === 'link' ? { name: `Deposit: ${room}, ${a.arrival} to ${a.departure} (#${m.confirmation})`, amount: m.room.deposit } : null,
            p.pet_fee === 'link' && m.room.petFee ? { name: `Pet fee: ${m.room.pets} pet(s), ${room} (#${m.confirmation})`, amount: m.room.petFee } : null,
          ].filter((x) => x !== null);
        });
        const what = `${p.deposit === 'link' ? 'the deposit' : 'the pet fee'}${p.deposit === 'link' && p.pet_fee === 'link' && made.some((m) => m.room.petFee) ? ' and pet fee' : ''} for booking ${made.map((m) => `#${m.confirmation}`).join(', ')}`;
        payment = await sendPaymentLink(ctx, { kind: 'booking', what, items, phone: a.phone, guestName: `${a.first_name} ${a.last_name}`, externalIds: made.map((m) => m.externalId), confirmation: made[0].confirmation, hasDeposit: p.deposit === 'link', paidSms: p.deposit === 'link' ? confirmationText : undefined }).catch((e) => {
          console.error('[danny] payment link failed', e);
          return { link_sent: false as const, reason: 'The payment link couldn’t be sent. The booking stands; take a message so the team arranges payment.' };
        });
      }
      // The booking confirmation by text: now, unless the deposit link went out (then it goes once they've paid,
      // with the receipt, so the guest isn't told "you're booked" before paying).
      let text_sent = false;
      const heldForDeposit = !!payment?.link_sent && p?.deposit === 'link';
      if (ctx.sms && !heldForDeposit) text_sent = await sendSms(ctx.sms, a.phone, confirmationText).then(() => true, () => false);
      return {
        booked: true,
        confirmation_numbers: made.map((m) => m.confirmation),
        total: money2(made.reduce((s, m) => s + m.room.total, 0)),
        text_sent,
        payment,
        next: payment?.link_sent
          ? `A payment link for ${payment.what} was texted.${heldForDeposit ? ' The booking confirmation is texted once they pay.' : ''} Tell the guest; follow the hotel's instructions on payments.`
          : undefined,
      };
    },
  }),

  find_reservation: tool({
    requires_pms: ['find_reservation'],
    description:
      'Find a booking Danny made, by the number the caller is calling from, the last 4 digits of the number on the booking, or the confirmation number (only the ways this hotel allows). Repeat digits back and get a yes before searching. If it says needs: last_name, ask for the last name on the booking and call again.',
    schema: z.object(Identify),
    async run(ctx, a) {
      const found = await identify(ctx, a);
      if (!found.ok) return found.result;
      if (!found.bookings.length) return NOT_FOUND;
      const all = found.bookings;
      return { found: true, bookings: all.map((b) => view(b, b.group_id ? all.filter((x) => x.group_id === b.group_id && x !== b) : [])) };
    },
  }),

  modify_reservation: tool({
    requires_pms: ['find_reservation', 'modify_reservation', 'quote'],
    description:
      'Change the dates, guests or room type of a booking Danny made. Identify it the same way as find_reservation, plus `booking` (its confirmation number). Only call after the guest confirmed the new details. If it returns action: take_message, take a message for the team instead.',
    schema: z.object({
      ...Identify,
      booking: z.string().describe('Confirmation number of the booking to change'),
      arrival: date.optional(),
      departure: date.optional(),
      adults: z.number().int().min(1).optional(),
      children: z.number().int().min(0).optional(),
      room_type_id: z.string().optional(),
    }),
    async run(ctx, a) {
      const own = await ownBooking(ctx, a);
      if (!own.ok) return own.result;
      const booking = own.booking;
      const { rules, hotel } = ctx.bundle;
      if (daysBefore(ctx, booking.arrival) < 0) return { modified: false, action: 'take_message', reason: STARTED };
      if (R.changeMode(rules, 'modify', daysBefore(ctx, booking.arrival)) === 'take_message') return { modified: false, action: 'take_message', reason: 'The team makes changes to bookings. Take a message with what the guest wants changed.' };
      if (!hotel.pms.write_enabled) return { modified: false, action: 'take_message', reason: 'Changes by phone aren’t switched on for this hotel yet.' };
      const arrival = a.arrival ?? booking.arrival;
      const departure = a.departure ?? booking.departure;
      if (a.arrival || a.departure) {
        const block = R.checkStay(rules, arrival, departure, today(ctx), nowTime(ctx));
        if (block) return { modified: false, reason: block.message, action: block.action };
      }
      const party = { adults: a.adults ?? booking.adults, children: a.children ?? booking.children };
      const problem = R.occupancyProblem(rules, party);
      if (problem) return { modified: false, reason: `Not possible: ${problem}.` };
      const r = await modifyBooking(ctx.pms, ctx.db, ctx.bundle, booking, { arrival, departure, room_type_id: a.room_type_id, ...party }, today(ctx));
      if (!r.ok) return { modified: false, reason: r.reason, action: r.code === 'unavailable' ? 'offer_other_dates_or_message' : undefined };
      return {
        modified: true,
        confirmation: r.confirmation,
        arrival: r.stay.arrival,
        departure: r.stay.departure,
        room: roomName(ctx, r.stay.room_type_id),
        adults: r.stay.adults,
        children: r.stay.children,
        new_total: r.room_total,
        pet_fee_due_at_property: r.pet_fee,
        stay_discount: r.discount,
      };
    },
  }),

  cancel_reservation: tool({
    requires_pms: ['find_reservation', 'cancel_reservation'],
    description:
      'Cancel a booking Danny made. Identify it like find_reservation, plus `booking` (its confirmation number). First call with confirm: false to get the cancellation terms for today, explain them, and only if the guest still wants to cancel call again with confirm: true. If it returns action: take_message, take a message instead.',
    schema: z.object({
      ...Identify,
      booking: z.string().describe('Confirmation number of the booking to cancel'),
      confirm: z.boolean().default(false).describe('true only after the guest heard the terms and still wants to cancel'),
      reason: z.string().optional().describe('Why the guest is cancelling, if they said'),
    }),
    async run(ctx, a) {
      const own = await ownBooking(ctx, a);
      if (!own.ok) return own.result;
      const booking = own.booking;
      const { rules, hotel } = ctx.bundle;
      if (booking.status === 'cancelled') return { cancelled: false, reason: 'That booking is already cancelled.' };
      const days = daysBefore(ctx, booking.arrival);
      if (days < 0) return { cancelled: false, action: 'take_message', reason: STARTED };
      const terms = R.cancellationTermsFor(rules, booking.room_type_id, days);
      const termsView = terms ? { days_before_arrival: days, outcome: terms.outcome, fee: terms.fee || undefined } : { days_before_arrival: days, outcome: 'see the cancellation policy' };
      if (R.changeMode(rules, 'cancel', days) === 'take_message') return { cancelled: false, terms: termsView, action: 'take_message', reason: 'Explain the terms; the team handles the cancellation. Take a message.' };
      if (!a.confirm) return { cancelled: false, terms: termsView, next: 'Explain these terms. If the guest still wants to cancel, call again with confirm: true.' };
      if (!hotel.pms.write_enabled) return { cancelled: false, action: 'take_message', reason: 'Cancelling by phone isn’t switched on for this hotel yet.' };
      const r = await cancelBooking(ctx.pms, ctx.db, ctx.bundle, booking, a.reason);
      if (!r.ok) return { cancelled: false, reason: r.reason };
      let text_sent = false;
      if (ctx.sms && booking.phone) text_sent = await sendSms(ctx.sms, booking.phone, fill(hotel.messages.cancellation_sms, { hotel: hotel.name, confirmation: `#${booking.confirmation}` })).then(() => true, () => false);
      return { cancelled: true, confirmation: booking.confirmation, terms: termsView, text_sent };
    },
  }),
};
