---
name: add-event
description: Add or change a hotel event (holiday dinner, private event, limited-seat sale) that Danny tells callers about and can cross-sell.
---

# Events in rules.yaml

```yaml
events:
  - id: thanksgiving-dinner-2027        # kebab-case, unique
    name: Thanksgiving Dinner
    date: "2027-11-25"
    end_date: "2027-11-25"              # optional
    description: Three-course dinner in the lodge, 6-9 PM.
    price: 65
    price_unit: per person
    capacity: 40                        # null = unlimited
    booking: request                    # request (reserve with Danny) | take_message | transfer | info_only
    cross_sell: true                    # mention to guests booking stays over these dates
```

Ask the owner: name, date(s), times, price and per what, limited or unlimited spots, how guests book (reserve with Danny, take a message, transfer, or information only), whether Danny should mention it to guests booking nearby dates, and any wording they want.

Danny gets a short events list in its prompt and the `get_events` tool for details; `check_availability` adds cross-sell events for the stay dates. To let guests reserve seats by phone, set `booking: request` and add a catalog item (setting `catalog`) of
`kind: event_seat` with `event_id`, the price, `price_unit: per_person` and `inventory` = the seats (null for
unlimited). Danny sells it with `request_extra`; if `payments.extras` is `link` the guest pays by a texted link, and
the team gets a job for each reservation (`staff_tasks.add_on`). Different prices (e.g. children) are separate items
with the same `event_id`: set the event's `capacity` and they share it (adult and child tickets draw from the same
seats; the items' own `inventory` is then ignored). All of this is settings: no code needed.
