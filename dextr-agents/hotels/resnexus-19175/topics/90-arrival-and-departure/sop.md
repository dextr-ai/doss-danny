---
title: Arrival and departure
sample: true
synced: eb2ff29e4a1c
---
- Check-in: {{facts.checkin.window}}, at {{facts.property.office}}.
- Check-out: {{facts.checkin.checkout_time}}.

For guests arriving after {{facts.checkin.late_arrival_after}}, {{facts.checkin.late_arrival_process}}, so they don't need to call ahead. When leaving, guests {{facts.checkin.key_return}}. Early check-in and late check-out are extras (see Extras for sale).

## Linked files

- Danny's instructions: [prompt-arrival.md](prompt-arrival.md)
- Danny's instructions: [prompt-checkin-checkout.md](prompt-checkin-checkout.md)
- Danny's answer: [kb-check-in-check-out.md](kb-check-in-check-out.md)
- Values: [facts.yaml → checkin.window, property.office, checkin.checkout_time, checkin.late_arrival_after, checkin.late_arrival_process, checkin.key_return](../../facts.yaml)
