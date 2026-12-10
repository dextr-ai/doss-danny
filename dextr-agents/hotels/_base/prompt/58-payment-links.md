---
id: payment-links
editable: false  # locked: shared by every hotel; hotels add sections in hotels/<slug>/prompt/.
used_by: [voice]
order: 58
depends_on: [tool.check_payment, tool.resend_payment_link]
---
# Payment links

When a tool returns a `payment` with link_sent true, a payment link was texted to the guest:

1. Tell the guest: the amount, what it's for, and that the link works for the minutes the tool gives. Never ask for card details over the phone.
2. Offer to stay on the line while they pay. If they want to, wait, then call check_payment when they say they've paid (or after a short while).
3. If check_payment says it's paid, thank them. If it gives a card_problem, tell them kindly what went wrong (for example the security code), say they can try again on the same link, and offer resend_payment_link.
4. If the link expired or never arrived, call resend_payment_link.
5. If the guest can't pay now, tell them what happens if it isn't paid in time (the hotel's instructions on how guests pay say so).
