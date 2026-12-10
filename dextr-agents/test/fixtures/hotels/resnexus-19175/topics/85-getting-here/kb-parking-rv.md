---
id: parking-rv
title: "Parking and RV Sites"
order: 8
editable: true
sample: true
depends_on: [facts.rv.max_length_feet, facts.rv.hookups, facts.rv.dump_station, facts.amenities.ev_charging]
---
# Parking and RV Sites

- Parking is free in the main lot by the Lodge House.
- **RV sites:** pull-through, for rigs up to {{facts.rv.max_length_feet}} feet, with {{facts.rv.hookups}}.
- **Dump station:** {{facts.rv.dump_station}}.
- **Electric car charging:** {{facts.amenities.ev_charging}}.
