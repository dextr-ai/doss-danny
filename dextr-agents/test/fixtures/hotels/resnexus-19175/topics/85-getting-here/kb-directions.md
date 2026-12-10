---
id: directions
title: "Directions and Getting Here"
order: 14
editable: true
sample: true
depends_on: [facts.location.reference_point, facts.location.from_i15, facts.property.address, facts.location.nearest_city, facts.location.minutes_to_city, facts.location.airport, facts.location.minutes_to_airport]
---
# Directions and Getting Here

- **Where we are:** near {{facts.location.reference_point}}.
- **From the freeway:** {{facts.location.from_i15}}.
- **Address for a map app:** {{facts.property.address}}.
- **Nearest city:** {{facts.location.nearest_city}}, about {{facts.location.minutes_to_city}} minutes away.
- **Airport:** {{facts.location.airport}}, about {{facts.location.minutes_to_airport}} minutes away.
