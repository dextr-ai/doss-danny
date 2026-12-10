---
id: house-rules
title: "House Rules"
order: 12
editable: true
sample: true
depends_on: [facts.house_rules.quiet_hours, facts.house_rules.smoking, facts.house_rules.smoking_fee, facts.house_rules.fires, facts.house_rules.visitors]
---
# House Rules

- **Quiet hours:** {{facts.house_rules.quiet_hours}}.
- **Smoking:** {{facts.house_rules.smoking}}. Smoking indoors is charged a ${{facts.house_rules.smoking_fee}} cleaning fee.
- **Fires:** {{facts.house_rules.fires}}.
- **Visitors:** {{facts.house_rules.visitors}}.
