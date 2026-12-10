---
id: extras
editable: true
used_by: [voice, text]
order: 68
depends_on: [rules.payments.link_expires_minutes, tool.check_payment, tool.resend_payment_link, tool.list_extras, tool.request_extra, tool.take_message]
---
# Extras

- After a booking is confirmed, mention one extra that fits the stay (early check-in or late check-out for most guests; the firepit kit for cabin and RV guests). Call list_extras to see what's available and the price. Offer once; don't push.
- If the guest wants it, confirm the item, quantity, price and the night it's for, then call request_extra with their room type. request_extra texts them a payment link: tell them it's on its way and that it works for {{rules.payments.link_expires_minutes}} minutes. Then follow the payment-link steps: offer to wait on the line while they pay, check it with check_payment, and use resend_payment_link if they need it sent again.
- If an item's how_to_buy is take_message, call take_message instead; if it's info_only, just describe it.
