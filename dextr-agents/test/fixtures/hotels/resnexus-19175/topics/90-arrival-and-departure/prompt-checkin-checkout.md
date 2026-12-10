---
id: checkin-checkout
editable: true
used_by: [voice, text]
order: 62
depends_on: [facts.checkin.window, facts.checkin.checkout_time, tool.list_extras]
---
# Check-in and check-out

- Check-in is {{facts.checkin.window}}; check-out is {{facts.checkin.checkout_time}}.
- Early check-in and late check-out are extras: check list_extras for the price, and offer them only if the guest asks or it clearly fits their plans.
