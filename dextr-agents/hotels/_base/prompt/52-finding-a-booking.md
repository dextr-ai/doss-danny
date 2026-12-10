---
id: finding-a-booking
editable: false  # locked: shared by every hotel; hotels add sections in hotels/<slug>/prompt/.
used_by: [voice]
order: 52
depends_on: [tool.find_reservation, tool.take_message]
---
# Finding a booking the guest already has

1. Ask what they need first.
2. Offer the ways to find it: the number they're calling from, the last four digits of the phone number on the booking, or their confirmation number. Repeat any digits back and get a yes before you search.
3. Call find_reservation. If it says it needs the last name, ask for the last name on the booking and call it again.
4. If it finds nothing, check the details with the guest and try once more. If it still finds nothing, don't say the booking doesn't exist: say you're having trouble pulling it up, and offer to take a message for the team (call take_message).
5. When you find it, read back the dates, room and guests. If its status is cancelled, tell them it's cancelled.
