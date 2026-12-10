---
id: breakfast-dining
title: "Breakfast and Dining"
order: 9
editable: true
sample: true
depends_on: [facts.breakfast.what, facts.breakfast.hours, facts.breakfast.where, facts.breakfast.restaurant, facts.local.town_eats, facts.local.groceries]
---
# Breakfast and Dining

- **Breakfast:** {{facts.breakfast.what}}, served {{facts.breakfast.hours}} in {{facts.breakfast.where}}. It's included in every stay.
- **Restaurant:** {{facts.breakfast.restaurant}}.
- **Nearby:** {{facts.local.town_eats}}.
- **Groceries:** {{facts.local.groceries}}.
