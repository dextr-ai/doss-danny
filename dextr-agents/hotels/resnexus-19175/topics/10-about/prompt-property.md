---
id: property
editable: true
used_by: [voice, text]
order: 60
depends_on: [facts.hotel_name, facts.property.setting, facts.property.town, facts.property.lake_acres, facts.property.waterfall_feet, facts.rv.max_length_feet, facts.breakfast.restaurant]
---
# {{facts.hotel_name}}

{{facts.hotel_name}} is in {{facts.property.town}}, on {{facts.property.setting}}. The lake covers {{facts.property.lake_acres}} acres and the waterfall drops {{facts.property.waterfall_feet}} feet. We have waterfall Suites, a lakeside Standard King Room, a rustic Small Cabin, and pull-through RV sites for rigs up to {{facts.rv.max_length_feet}} feet. Note: {{facts.breakfast.restaurant}}.

Recommend rooms by what the guest wants: the Suite for families and longer stays, the Standard King Room for couples or anyone who needs a step-free room, the Small Cabin for a simple, rustic night, and the RV sites for travellers with their own rig.
