---
id: cancellation-policy
title: "Cancellation Policy"
order: 1
editable: true
sample: true
depends_on: [rules.cancellation.tiers.0.min_days_before, rules.cancellation.tiers.0.fee, rules.cancellation.tiers.1.min_days_before, facts.cancellation.whole_house_notice_days]
---
# Cancellation Policy

How much a guest gets back depends on how far ahead they cancel:

- **{{rules.cancellation.tiers.0.min_days_before}} or more days before arrival:** a full refund, less a ${{rules.cancellation.tiers.0.fee}} processing fee per room.
- **At least {{rules.cancellation.tiers.1.min_days_before}} days, but fewer than {{rules.cancellation.tiers.0.min_days_before}}:** no refund, but the amount paid becomes a credit for a future stay.
- **Fewer than {{rules.cancellation.tiers.1.min_days_before}} days before arrival:** no refund or credit.

Shortening a stay or checking out early is charged in full; if the room is rebooked, the team may refund some or all of it. Whole-house bookings and some holidays need {{facts.cancellation.whole_house_notice_days}} days' notice.
