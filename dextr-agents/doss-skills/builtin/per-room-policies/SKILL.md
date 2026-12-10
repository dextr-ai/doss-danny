---
name: per-room-policies
description: Set pet, deposit or cancellation rules that differ by room type (unit group).
---

# Per-room rules in rules.yaml

Room types are PMS unit groups. Get their IDs and names with `resnexus_get_room_types` (also listed in hotel.yaml `rooms:`). Describe rooms to the owner by name, never by ID.

Each policy = a base rule + `overrides`. The first override listing the room's unit group wins and is merged over the base.

```yaml
pets:
  base: { allowed: true, max_per_room: 2, fee: { amount: 15, per: pet_per_night } }
  overrides:
    - unit_groups: [18150, 18151]     # RV sites
      fee: { amount: 5, per: pet_per_night }
    - unit_groups: [18170]
      allowed: false
      note: No pets in the cabins
deposit:
  tiers:                                # matched by number of nights, in order
    - { min_nights: 1, max_nights: 2, type: first_night_plus_tax }
    - { min_nights: 3, type: percentage, value: 50 }
  overrides:
    - unit_groups: [33544]
      tiers: [{ min_nights: 1, type: full }]
cancellation:
  base: { deadline_days: 7, fee: 35, text: "Plain-language policy Danny can read out." }
  overrides:
    - unit_groups: [33544]
      deadline_days: 30
      text: "..."
```

- Pet fee `per`: `pet_per_night`, `pet_per_stay`, or `stay` (flat per booking).
- Deposit `type`: `first_night_plus_tax`, `percentage` (value = %), `flat` (value = $), `full`, `pms_default` (use the PMS amount).
- No `pets` section means no pets anywhere.

**One source of truth.** Amounts in rules.yaml are never copied into facts.yaml, prompt sections or the KB; show a single rule value with `{{rules.path}}` (e.g. `{{rules.cancellation.base.fee}}`). Danny quotes them from tools: `get_rooms_info` lists each room's pet rule and `check_availability` prices the stay. KB text should describe the policy in words ("pet fees vary by room; Danny will quote the exact fee") and point to the tool.

Questions to ask the owner: which rooms (by name), the amount and whether it's per pet / per night, the max pets, and from when it applies. Also check the topic's KB answer (e.g. `topics/20-pets/kb.md`, listed in the topic's "Linked files") so Danny's answers match the rule.

Per-room rules come from the owner's SOP (skill `sop`): the topic shows the whole setting with `{{explain.<setting>}}` (room names come from hotel.yaml), so changing an amount is a setting edit only; the topic's text changes only if what it says in words changes. Read the topic with `stack_show_topic` first.
