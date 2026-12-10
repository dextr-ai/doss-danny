import { z } from 'zod';
import { findKbSections, renderValues } from '../../hotelkit/prompt.js';
import * as R from '../../hotelkit/rules.js';
import * as pms from '../../dextr-pms/store.js';
import { phoneKey } from '../../phone.js';
import { date, fill, money2, nowTime, today, tool, type ToolCtx } from './kit.js';
import { createTask, type NewTask } from '../../dextr-pms/tasks.js';
import { sendPaymentLink } from './payments.js';

// Extras, answers, events, messages and live transfer.

/** Saves a message for the hotel team. */
async function saveMessage(ctx: ToolCtx, m: { guest_name: string; phone: string; reason: string }) {
  await ctx.db.execute({
    sql: 'INSERT INTO messages (hotel, call_id, guest_name, phone, reason, phone_key) VALUES (?,?,?,?,?,?)',
    args: [ctx.bundle.hotel.slug, ctx.callId ?? null, m.guest_name, m.phone, m.reason, phoneKey(ctx.callerPhone)],
  });
}

/** Asks Vapi to put the live call through to a number, with a short handover to the person who answers. */
async function startTransfer(ctx: ToolCtx, phone: string, reason: string, name?: string): Promise<boolean> {
  const t = ctx.bundle.rules.transfer!;
  const hotel = ctx.bundle.hotel.name;
  // Vapi's controlUrl may or may not end in /control (Daisy appends it in production).
  const url = ctx.controlUrl!.replace(/\/+$/, '').endsWith('/control') ? ctx.controlUrl! : `${ctx.controlUrl!.replace(/\/+$/, '')}/control`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(8000),
    body: JSON.stringify({
      type: 'transfer',
      content: fill(t.intro_message, { name: name ?? 'a member of our team', hotel }),
      destination: {
        type: 'number',
        number: phone,
        message: '', // the guest already heard `content`
        transferPlan: {
          mode: 'warm-transfer-experimental',
          // A transfer assistant briefs the person who answers; busy or no answer brings the guest back to Danny.
          transferAssistant: {
            firstMessage: fill(t.manager_intro, { hotel, reason }),
            firstMessageMode: 'assistant-speaks-first',
            maxDurationSeconds: 120,
            silenceTimeoutSeconds: 30,
            assistantHooksInheritEnabled: false, // the guest's call must not end when this leg does
            model: {
              provider: 'openai',
              model: 'gpt-4.1',
              messages: [{ role: 'system', content: `You connect a hotel guest to a member of the ${hotel} team. Say the first message, then transfer immediately. If nobody answers or they decline, end your part without hanging up on the guest.` }],
            },
          },
          fallbackPlan: { message: t.fallback_message, endCallEnabled: false },
        },
      },
    }),
  }).catch((e) => {
    console.error('[danny] transfer request failed', e);
    return null;
  });
  return !!res && res.ok;
}

export const serviceTools = {
  list_extras: tool({
    requires_pms: ['add_ons'],
    description:
      'Extras the hotel sells (early check-in, late check-out, add-ons, retail, gift cards, event seats) with price, the most per order, and how many are left. Pass room_type_id to see only what applies to that room, and for_date for stock on a night.',
    schema: z.object({ room_type_id: z.string().optional(), for_date: date.optional() }),
    async run(ctx, a) {
      const items = ctx.bundle.rules.catalog.items.filter((i) => i.active && (!a.room_type_id || !i.unit_groups || i.unit_groups.includes(a.room_type_id)));
      return {
        extras: await Promise.all(
          items.map(async (i) => ({
            item_id: i.id,
            name: i.name,
            kind: i.kind,
            description: renderValues(i.description, ctx.bundle),
            price: i.price,
            amounts: i.amounts, // gift cards: the values a guest can choose
            price_unit: i.price_unit,
            max_per_order: i.max_per_order,
            only_for_room_types: i.unit_groups,
            stock: await ((p) => (p.capacity === null ? 'unlimited' : p.per === 'night' && !a.for_date ? 'per night: pass for_date' : pms.remaining(ctx.db, ctx.bundle.hotel.slug, i, a.for_date, p)))(R.stockPool(ctx.bundle.rules, i)),
            how_to_buy: i.how_to_buy,
          })),
        ),
      };
    },
  }),

  request_extra: tool({
    requires_pms: ['add_ons'],
    description:
      'Record a guest’s request for an extra or gift card from list_extras (how_to_buy "request"). Depending on the hotel, the guest gets a payment link by text, or the team confirms it and collects payment. Gift cards: pass the amount the guest chose. Only call after the guest agreed to the item, quantity and price.',
    schema: z.object({
      item_id: z.string(),
      quantity: z.number().int().min(1).default(1),
      guest_name: z.string(),
      phone: z.string().describe('Callback number'),
      confirmation: z.string().optional().describe('Their booking confirmation number, if any'),
      room_type_id: z.string().optional().describe('Room type they’re staying in (needed for room-specific extras)'),
      for_date: date.optional().describe('The night or day it’s for'),
      amount: z.number().positive().optional().describe('Gift cards: the value the guest chose'),
      notes: z.string().optional(),
    }),
    async run(ctx, a) {
      const item = ctx.bundle.rules.catalog.items.find((i) => i.id === a.item_id && i.active);
      if (!item) return { requested: false, reason: 'That item isn’t for sale. Use list_extras.' };
      if (item.unit_groups && !(a.room_type_id && item.unit_groups.includes(a.room_type_id))) {
        return { requested: false, reason: `Only for guests staying in: ${item.unit_groups.map((id) => ctx.bundle.hotel.rooms[id] ?? id).join(', ')}.` };
      }
      if (item.how_to_buy !== 'request') return { requested: false, action: item.how_to_buy, reason: item.how_to_buy === 'take_message' ? 'Take a message for the team about this item.' : 'This item is information only.' };
      const { rules, hotel } = ctx.bundle;
      const gift = item.kind === 'gift_card';
      // Gift cards: the value the guest chose (one of the hotel's amounts, if it lists them).
      const value = gift && a.amount !== undefined ? a.amount : item.price;
      if (gift && item.amounts && !item.amounts.includes(value)) return { requested: false, reason: `Gift cards come in ${item.amounts.map((x) => `$${x}`).join(', ')}.` };
      const byLink = !!rules.payments && (gift ? rules.payments.gift_cards : rules.payments.extras) === 'link' && !!ctx.payments;
      // A running promotion for these comes off when the guest pays by link.
      const promo = byLink ? R.activePromotions(rules, today(ctx)).find((x) => x.current && x.applies_to?.includes(gift ? 'gift_cards' : 'extras')) : undefined;
      if (promo?.max_amount && value * a.quantity > promo.max_amount) return { requested: false, reason: `${promo.name} is for up to $${promo.max_amount} per purchase.` };
      const unitPrice = promo?.current ? money2(value * (1 - promo.current.percent / 100)) : value;
      const order = await pms.createOrder(ctx.db, {
        hotel: hotel.slug,
        item,
        pool: R.stockPool(rules, item),
        unitPrice,
        quantity: a.quantity,
        guestName: a.guest_name,
        phone: a.phone,
        callerPhone: ctx.callerPhone,
        callId: ctx.callId,
        confirmation: a.confirmation,
        forDate: a.for_date,
        notes: a.notes,
      });
      if (!order.ok) return { requested: false, reason: order.reason };
      // ResNexus has no API for extras or gift cards: a job for the team to add or issue it there. A gift card's job
      // carries its face value; an extra's, what the guest pays. Paid by link, the job appears once it's paid.
      const job: NewTask = {
        hotel: hotel.slug,
        type: gift ? 'gift_card' : 'add_on',
        orderId: order.order_id,
        values: { confirmation: a.confirmation, booking: a.confirmation ? undefined : `${a.guest_name}’s stay (no booking number given)`, amount: gift ? money2(value * a.quantity) : order.total, item: item.name, quantity: a.quantity, guest: a.guest_name, phone: a.phone },
      };
      const promotion = promo?.current ? { name: promo.name, percent: promo.current.percent, code: promo.current.code } : undefined;
      if (!byLink) {
        await createTask(ctx.db, rules, job);
        return { requested: true, order_id: order.order_id, total: order.total, note: 'Tell the guest the team will confirm it and arrange payment.' };
      }
      const payment = await sendPaymentLink(ctx, {
        kind: gift ? 'gift_card' : 'extra',
        what: gift ? `a $${value} gift card${a.quantity > 1 ? ` × ${a.quantity}` : ''}` : `${a.quantity} × ${item.name}`,
        items: [{ name: gift ? `${item.name}: $${value} value${promotion ? ` (${promotion.percent}% off, ${promotion.name})` : ''}` : item.name, amount: unitPrice, quantity: a.quantity }],
        phone: a.phone,
        guestName: a.guest_name,
        confirmation: a.confirmation,
        orderId: order.order_id,
        onPaid: job,
      }).catch((e) => {
        console.error('[danny] payment link failed', e);
        return { link_sent: false as const, reason: 'The payment link couldn’t be sent; the team will arrange payment.' };
      });
      if (!payment.link_sent) await createTask(ctx.db, rules, job); // no link went out: the team arranges payment
      return { requested: true, order_id: order.order_id, total: order.total, value: gift ? money2(value * a.quantity) : undefined, promotion, payment, note: payment.link_sent ? 'Tell the guest a payment link was texted to them.' : 'Tell the guest the team will confirm it and arrange payment.' };
    },
  }),

  search_knowledge_base: tool({
    requires_pms: [],
    description:
      'Read knowledge base topics and the hotel’s own policies (SOP). Pick 1-3 titles from the topic list. SOP sections are the owner’s words about how the hotel runs: use them to answer accurately, in your own words.',
    schema: z.object({ topics: z.array(z.string()).min(1).max(3).describe('Topic titles, e.g. ["Cancellation Policy"]') }),
    async run(ctx, a) {
      const sections = findKbSections(ctx.bundle, a.topics);
      return sections.length ? { sections } : { sections: [], note: 'No matching topic. Say you are not sure and offer to take a message.' };
    },
  }),

  get_events: tool({
    requires_pms: [],
    description: 'Events at the hotel (dinners, holidays, private events) between two dates, with price, capacity and how to book.',
    schema: z.object({ from: date.optional(), to: date.optional() }),
    async run(ctx, a) {
      const from = a.from ?? today(ctx);
      const events = R.eventsBetween(ctx.bundle.rules, from, a.to ?? R.addDays(from, 365));
      return { events: events.map(({ cross_sell: _c, ...e }) => e) };
    },
  }),

  take_message: tool({
    requires_pms: [],
    description: 'Save a message for the hotel team. Use for escalations, requests you can’t complete, and when the guest asks for a person and you can’t transfer them.',
    schema: z.object({
      guest_name: z.string(),
      phone: z.string().describe('Callback number'),
      reason: z.string().describe('The specific request, with dates or confirmation number if relevant'),
    }),
    async run(ctx, a) {
      await saveMessage(ctx, a);
      return { saved: true };
    },
  }),

  transfer_to_manager: tool({
    requires_pms: [],
    description:
      'Put the caller through to a member of the team, live. Only for the situations listed in your instructions. Say nothing after calling it if transferred: true. If transferred: false, don’t try again: offer to take a message. If the caller comes back to you after a transfer (nobody picked up), take a message with take_message.',
    schema: z.object({
      situation: z.string().describe('The situation id from your instructions, e.g. "gift_cards"'),
      reason: z.string().describe('One sentence on what the guest needs, for the person picking up'),
      guest_name: z.string().optional(),
    }),
    async run(ctx, a) {
      const decision = R.transferDecision(ctx.bundle.rules, a.situation, today(ctx), nowTime(ctx));
      if (!decision.transfer) return { transferred: false, reason: `Not transferred: ${decision.reason}.`, next: 'Offer to take a message.' };
      if (!ctx.controlUrl) return { transferred: false, reason: 'Not transferred: live transfer only works on a phone call.', next: 'Offer to take a message.' };
      const ok = await startTransfer(ctx, decision.phone, a.reason, decision.name);
      // Keep a record for the team either way.
      // Vapi accepting the request doesn't mean anyone answered: record it as requested, not as connected.
      await saveMessage(ctx, { guest_name: a.guest_name ?? 'Caller', phone: ctx.callerPhone ?? '', reason: `${ok ? 'Live transfer requested (check whether it was answered)' : 'Transfer failed'} (${a.situation}): ${a.reason}` });
      return ok ? { transferred: true } : { transferred: false, reason: 'Not transferred: the transfer didn’t go through.', next: 'Apologise and offer to take a message.' };
    },
  }),
};
