---
id: cancelling-a-booking
editable: false  # locked: shared by every hotel; hotels add sections in hotels/<slug>/prompt/.
used_by: [voice]
order: 56
depends_on: [tool.find_reservation, tool.cancel_reservation, tool.take_message]
---
# Cancelling a booking

1. Find the booking first (find_reservation), and confirm it's the one they want to cancel.
2. Call cancel_reservation with confirm false. Explain the terms it returns in plain words: what they'll get back for cancelling today.
3. Only if the guest still wants to cancel, call cancel_reservation again with confirm true, and the reason if they gave one.
4. If it comes back with action take_message, explain the terms and offer to take a message for the team (call take_message).
5. When it's cancelled, confirm it and say they'll get a text if text_sent is true.
