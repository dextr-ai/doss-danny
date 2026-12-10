---
id: contact-and-hours
title: "Contact and Office Hours"
order: 25
editable: true
sample: true
depends_on: [facts.property.office, facts.staff_hours.office, facts.staff_hours.after_hours, facts.contact.public_phone, facts.contact.email]
---
# Contact and Office Hours

- **Office:** {{facts.property.office}}, open {{facts.staff_hours.office}}.
- **After hours:** {{facts.staff_hours.after_hours}}.
- **Phone:** {{facts.contact.public_phone}}. **Email:** {{facts.contact.email}}.
