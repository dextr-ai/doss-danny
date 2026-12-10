---
title: Changing and cancelling bookings by phone
sample: true
synced: 856429cd6d72
---
How Danny finds a booking made by phone:

{{explain.reservation_lookup}}

What Danny does with it:

{{explain.reservation_changes}}

The cancellation terms he explains are the ones that apply on the day the guest cancels. Any difference in price after a change is settled {{facts.payments.balance_due}}. Danny can only see bookings made by phone with him: for a booking made on our website, with a travel site or with our team, he takes a message for the team.

## Linked files

- Danny's instructions: [prompt-existing-bookings.md](prompt-existing-bookings.md)
- Danny's answer: [kb-changing-or-cancelling.md](kb-changing-or-cancelling.md)
- Settings: [rules.yaml → reservation_lookup, reservation_changes](../../rules.yaml)
- Values: [facts.yaml → payments.balance_due](../../facts.yaml)
