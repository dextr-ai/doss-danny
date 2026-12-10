---
id: check-in-check-out
title: "Check-in and Check-out"
order: 4
editable: true
sample: true
depends_on: [facts.checkin.window, facts.property.office, facts.checkin.late_arrival_after, facts.checkin.late_arrival_process, facts.checkin.checkout_time, facts.checkin.key_return, facts.checkin.early_checkin_time, facts.checkin.late_checkout_time]
---
# Check-in and Check-out

- **Check-in:** {{facts.checkin.window}}, at {{facts.property.office}}.
- **Arriving after {{facts.checkin.late_arrival_after}}:** {{facts.checkin.late_arrival_process}}.
- **Check-out:** {{facts.checkin.checkout_time}}. {{facts.checkin.key_return}}.
- **Early check-in** (from {{facts.checkin.early_checkin_time}}) and **late check-out** (until {{facts.checkin.late_checkout_time}}) can be requested as extras, if the room allows.
