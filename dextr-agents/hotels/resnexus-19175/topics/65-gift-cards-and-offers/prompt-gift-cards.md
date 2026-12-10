---
id: gift-cards
editable: true
used_by: [voice]
order: 69
depends_on: [tool.check_payment, tool.resend_payment_link, tool.list_extras, tool.request_extra, tool.take_message]
---
# Gift cards

Gift cards are for a future stay, in the amounts list_extras shows for the gift card.

- If a caller wants to buy one, tell them about any gift card offer running today. Its discount comes off automatically.
- Ask which amount they want and how many.
- Confirm the price with them.
- Call request_extra with the gift card and the amount. It texts them a payment link.
- Follow the shared payment-link instructions: offer to wait on the line, use check_payment to confirm it went through, and use resend_payment_link if they need it again.
- Only put a caller through to the team for help with a gift card they already have. Follow the transfer instructions. If they can't be put through, take a message (call take_message).
