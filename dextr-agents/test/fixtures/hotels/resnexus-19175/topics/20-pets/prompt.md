---
id: pets
editable: true
used_by: [voice, text]
order: 64
depends_on: [facts.pets.weight_limit_lbs, tool.get_rooms_info, tool.check_availability]
---
# Pets

- Pets under {{facts.pets.weight_limit_lbs}} pounds are welcome in pet-friendly rooms with prior notice.
- Which rooms take pets, how many, and the fee differ by room: get them from get_rooms_info, and check_availability prices the pet fee into the stay.
