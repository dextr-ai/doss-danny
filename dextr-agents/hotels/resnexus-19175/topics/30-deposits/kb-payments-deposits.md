---
id: payments-deposits
title: Payments and Deposits
order: 2
editable: true
depends_on: [rules.deposit.tiers.0.value, rules.payments.link_expires_minutes, facts.payments.scheduled_deposit_pct, facts.payments.scheduled_days_before, facts.payments.balance_due, facts.payments.cards]
---
# Payments and Deposits

- **At booking:** {{rules.deposit.tiers.0.value}}% of the stay, paid by a secure payment link texted during the call. The link works for {{rules.payments.link_expires_minutes}} minutes. The exact amount for each room is in the price quote.
- **Before arrival:** another {{facts.payments.scheduled_deposit_pct}}% is collected {{facts.payments.scheduled_days_before}} days before arrival. Last-minute bookings pay both at booking.
- **The rest:** paid {{facts.payments.balance_due}}.
- **Cards:** {{facts.payments.cards}}.
- **Pet fees, extras and gift cards:** when bought by phone, these are also paid by a texted payment link.
- The phone assistant never takes card details over the phone.
