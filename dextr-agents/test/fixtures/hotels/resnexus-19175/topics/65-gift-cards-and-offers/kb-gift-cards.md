---
id: gift-cards
title: "Gift Cards"
order: 17
editable: true
sample: true
depends_on: [facts.hotel_name, rules.promotions.0.url, rules.promotions.0.name, rules.promotions.0.from, rules.promotions.0.to, rules.promotions.0.tiers.0.percent, rules.promotions.0.tiers.0.until, rules.promotions.0.tiers.0.code, rules.promotions.0.tiers.1.percent, rules.promotions.0.tiers.1.until, rules.promotions.0.tiers.1.code, rules.promotions.0.max_amount]
---
# Gift Cards

- Gift cards are for a future stay at {{facts.hotel_name}}, and can be bought online at {{rules.promotions.0.url}} or through the team.
- **{{rules.promotions.0.name}}:** from {{rules.promotions.0.from}} to {{rules.promotions.0.to}}. {{rules.promotions.0.tiers.0.percent}}% off until {{rules.promotions.0.tiers.0.until}} with code {{rules.promotions.0.tiers.0.code}}, then {{rules.promotions.0.tiers.1.percent}}% off until {{rules.promotions.0.tiers.1.until}} with code {{rules.promotions.0.tiers.1.code}}. Up to ${{rules.promotions.0.max_amount}} per purchase.
- Gift cards can't be used for extras, and can't be exchanged for cash.
