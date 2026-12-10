---
id: property-overview
title: "About the Property"
order: 5
editable: true
sample: true
depends_on: [facts.hotel_name, facts.property.setting, facts.property.town, facts.property.elevation_feet, facts.property.lake_acres, facts.property.waterfall_feet, facts.property.office, facts.staff_hours.office, facts.contact.public_phone, facts.contact.email, facts.property.website, facts.property.address]
---
# About the Property

{{facts.hotel_name}} sits on {{facts.property.setting}}, in {{facts.property.town}}, at {{facts.property.elevation_feet}} feet. The lake covers {{facts.property.lake_acres}} acres, and the waterfall drops {{facts.property.waterfall_feet}} feet.

- **Rooms:** waterfall Suites, a lakeside Standard King Room, a rustic Small Cabin, and pull-through RV sites.
- **Office:** {{facts.property.office}}, open {{facts.staff_hours.office}}.
- **Phone:** {{facts.contact.public_phone}}. **Email:** {{facts.contact.email}}. **Website:** {{facts.property.website}}.
- **Address:** {{facts.property.address}}.
