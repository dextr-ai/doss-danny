---
id: groups-and-weddings
title: "Groups, Weddings and Events"
order: 19
editable: true
sample: true
depends_on: [rules.escalation.group_booking.rooms_over, facts.groups.events, facts.cancellation.whole_house_notice_days]
---
# Groups, Weddings and Events

- Up to {{rules.escalation.group_booking.rooms_over}} rooms can be booked by phone.
- **Bigger groups:** {{facts.groups.events}}, so the phone assistant puts the caller through to the team, or takes a message.
- Whole-house bookings need {{facts.cancellation.whole_house_notice_days}} days' notice to cancel.
