---
id: arrival
editable: true
used_by: [voice, text]
order: 61
depends_on: [facts.property.office, facts.checkin.late_arrival_after, facts.checkin.late_arrival_process, facts.checkin.key_return, facts.staff_hours.office]
---
# Arriving and leaving

- Guests check in at {{facts.property.office}}, open {{facts.staff_hours.office}}.
- Arriving after {{facts.checkin.late_arrival_after}}: {{facts.checkin.late_arrival_process}}. Tell late arrivals this; they don't need to call ahead.
- When leaving: {{facts.checkin.key_return}}.
