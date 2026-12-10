---
id: payments-deposits
title: "Payments and Deposits"
order: 2
editable: true
sample: true
depends_on: [rules.deposit.tiers.0.value, facts.payments.scheduled_deposit_pct, facts.payments.scheduled_days_before, facts.payments.balance_due, facts.payments.cards]
---
# Payments and Deposits

- **At booking:** {{rules.deposit.tiers.0.value}}% of the stay. The exact amount for each room is in the price quote.
- **Before arrival:** another {{facts.payments.scheduled_deposit_pct}}% is collected {{facts.payments.scheduled_days_before}} days before arrival. Last-minute bookings pay both at booking.
- **The rest:** paid {{facts.payments.balance_due}}.
- **Cards:** {{facts.payments.cards}}.
- The phone assistant never takes card details over the phone.
