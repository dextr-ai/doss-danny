---
id: discounts
title: "Discounts"
order: 16
editable: true
sample: true
depends_on: [rules.length_of_stay_discount.rules.0.percent, rules.length_of_stay_discount.rules.0.min_nights, rules.length_of_stay_discount.rules.1.percent, rules.length_of_stay_discount.rules.1.min_nights, rules.length_of_stay_discount.rules.1.max_nights]
---
# Discounts

- **Longer stays:** {{rules.length_of_stay_discount.rules.0.percent}}% off the room rate for {{rules.length_of_stay_discount.rules.0.min_nights}} nights or more, in any room; {{rules.length_of_stay_discount.rules.1.percent}}% off for {{rules.length_of_stay_discount.rules.1.min_nights}} to {{rules.length_of_stay_discount.rules.1.max_nights}} nights in a Suite or the Standard King Room. The quote includes it.
- Running offers, such as gift card sales, are in "Gift Cards". There are no other discounts.
