import { z } from 'zod';
import { defineConfig, list } from './types.js';

// Payment links from Dextr's payment provider (Stripe-compatible). ResNexus can't take payments through its API
// for us, so everything a guest pays by phone goes through a link texted to them. Absent = no links (as before).

const How = z.enum(['link', 'at_property']);

export const payments = defineConfig({
  key: 'payments',
  title: 'Payments by link',
  description:
    'What guests pay by a link texted during the call (Stripe-compatible provider) and what they pay at the property: room deposit, pet fee, extras, gift cards. How long a link works, whether Danny waits on the line while the guest pays, and what happens to a booking whose deposit isn’t paid in time: keep it and give the team a job, or cancel it. Plus the text message wording ({hotel} {amount} {what} {url} {minutes}).',
  perRoom: false,
  schema: z.strictObject({
    deposit: How.default('at_property'),
    pet_fee: How.default('at_property'),
    extras: How.default('at_property'),
    gift_cards: How.default('link'),
    link_expires_minutes: z.number().int().min(5).max(1440).default(30),
    wait_on_line: z.boolean().default(true),
    unpaid_deposit: z.enum(['keep_and_task', 'cancel']).default('keep_and_task'),
    link_sms: z.string().default('{hotel}: please pay {amount} for {what} here: {url} (this link works for {minutes} minutes).'),
    paid_sms: z.string().default('{hotel}: thank you, we received your payment of {amount} for {what}.'),
  }),
  explain: (v) => {
    const how = (x: string) => (x === 'link' ? 'by a payment link texted during the call' : 'at the property');
    return list([
      `Room deposit: ${how(v.deposit)}.`,
      `Pet fee: ${how(v.pet_fee)}.`,
      `Extras: ${how(v.extras)}.`,
      `Gift cards: ${how(v.gift_cards)}.`,
      `Links work for ${v.link_expires_minutes} minutes${v.wait_on_line ? '; Danny offers to wait on the line while the guest pays' : ''}.`,
      `Deposit not paid in time: ${v.unpaid_deposit === 'cancel' ? 'the booking is cancelled and the team gets a job' : 'the booking stays and the team gets a job to follow up'}.`,
    ]);
  },
});
