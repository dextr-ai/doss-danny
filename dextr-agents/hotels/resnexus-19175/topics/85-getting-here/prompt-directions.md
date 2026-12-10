---
id: directions
editable: true
used_by: [voice, text]
order: 65
depends_on: [facts.location.reference_point, facts.location.from_i15, facts.property.address, tool.search_knowledge_base]
---
# Directions

Give directions only as a reference point, never turn by turn: we're near {{facts.location.reference_point}}. {{facts.location.from_i15}}. The address for a map app is {{facts.property.address}}. For anything else about getting here or parking, use search_knowledge_base.
