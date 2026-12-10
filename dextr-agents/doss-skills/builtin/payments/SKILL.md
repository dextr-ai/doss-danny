---
name: payments
description: "Payment links (deposits, pet fees, extras, gift cards) through Dextr's Stripe-compatible provider: settings, what Danny says, checking payments and refunds. Use for any owner request about how guests pay, unpaid deposits, failed cards or refunds."
---

# Payments

ResNexus can't take payments from us, so guests pay by a **payment link** texted during the call. The provider is
Stripe-compatible (today the local fake-stripe test service; real Stripe later by changing keys). Card details never
go over the phone.

## The setting (rules.yaml `payments`)

| Field | Meaning |
|---|---|
| deposit / pet_fee / extras / gift_cards | `link` (paid by link during the call) or `at_property` |
| link_expires_minutes | how long a link works (5–1440) |
| wait_on_line | Danny offers to stay on the line while the guest pays |
| unpaid_deposit | `keep_and_task` (booking stays, the team gets a job) or `cancel` (booking cancelled, the team gets a job) |
| link_sms / paid_sms | text message wording: {hotel} {amount} {what} {url} {minutes} |

Absent = no links (everything at the property, the team arranges payment). Change it like any setting (the settings editor, then `apply_change`): the setting is
shown by the SOP topic about deposits and payments (`{{explain.payments}}`), so the topic updates itself; edit its text
only if what it says in words changes. Danny's prompt gets a generated "How guests pay" section from it, and the shared
"Payment links" section when `check_payment` and `resend_payment_link` are on in tools.yaml (switch them on with a
`tools` edit). That changes the voice prompt, so ask the owner (`ask_user`)
whether to update the phone agent now, and call `sync_phone_agent` only after they say yes.

Promotions can apply to payments by link: `promotions[].applies_to: [gift_cards, extras]` takes the running
discount off (up to `max_amount` per purchase). Gift card values come from the catalog item's `amounts`.

## Looking at payments

- `dextr_list_payments`: links Danny sent and what happened (open, paid, expired, refunded), in dollars.
- The provider's MCP (`payments_stripe_api_search` / `_read` / `_write`, `payments_get_balance_summary`): the
  provider's own records. Amounts there are in **cents**. Reads are free.

## Refunds and other money moves

`payments_stripe_api_write` with `refunds.create` and the payment's `payment_intent` (from `dextr_list_payments`).
It needs a person's approval. Tell the owner the amount in dollars and what it's for before asking. A refund updates
Dextr PMS automatically (webhook) and notes it on the team's job. Don't create payment links by hand for guests:
Danny does that during calls.
