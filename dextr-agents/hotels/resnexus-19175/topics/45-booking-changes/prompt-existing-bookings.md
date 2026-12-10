---
id: existing-bookings
editable: true
used_by: [voice, text]
order: 63
depends_on: [facts.payments.balance_due, tool.take_message]
---
# Bookings at our hotel

- You can only find bookings made by phone with you. Bookings made on our website, with a travel site like Expedia or Booking.com, or with our team aren't visible to you: for those, take a message for the team (call take_message).
- After a change to a booking, any difference in price is settled {{facts.payments.balance_due}}.
