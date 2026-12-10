---
name: resnexus
description: "What ResNexus (Availability Exchange) can and can't do for a hotel, and what Dextr does instead. Read before promising an owner anything that touches reservations, prices, pets, add-ons, gift cards, payments or policies on a ResNexus hotel."
---

# ResNexus in one page

Dextr connects to ResNexus as an **OTA partner** through the Availability Exchange (AE) API. The full reference,
with every endpoint, field and quirk, is `pms/resnexus/api-reference.md` (read it with `read_file` when you need
detail). `stack_list_capabilities` shows the same map per hotel, with the Danny tools that use each capability.

## What the API does (and Danny/DOSS use)

| Need | Endpoint | DOSS tool | Danny tool |
|---|---|---|---|
| Room types, capacity | getunitgroups | resnexus_get_room_types | get_rooms_info |
| Availability + price for a stay | getAllAvailability | resnexus_get_availability | check_availability |
| Price/inventory/min-stay calendar | getcalendar | resnexus_get_calendar | (other dates) |
| Exact quote | getquote | resnexus_get_quote | create/modify |
| Book / change / cancel **our own** bookings | addreservation / modifyreservation / cancelreservation | resnexus_create/modify/cancel_reservation (approval) | create/modify/cancel_reservation |
| Policy text | getpolicies | resnexus_get_policies | — |

## What the API can't do, and what we do instead

| Can't (API) | Instead | Where it lives |
|---|---|---|
| Pet count or pet fee on a booking | Danny prices pets from the `pets` setting; the fee is written in the reservation notes, recorded in Dextr PMS as a charge, and a **staff task** says "add $X pet fee to #N in ResNexus" | rules.yaml `pets`, `staff_tasks`; Dextr PMS charges + tasks |
| Add-ons (early check-in, late check-out, firepits…) on a booking | Sold from the Dextr catalog; order + staff task to add it in ResNexus | rules.yaml `catalog`; Dextr PMS orders + tasks |
| Gift cards / retail | Catalog items of kind `gift_card`; request (and payment link when payments are on) + staff task to issue it in ResNexus | rules.yaml `catalog`, `promotions` |
| Promo codes, rate plans, discounts on the booking | Discounts Danny quotes (length of stay, promotions) are Dextr's; a staff task says to apply them in ResNexus | rules.yaml `length_of_stay_discount`, `promotions`, `staff_tasks` |
| Read back a reservation | Only bookings Danny made, from the Dextr ledger; anything else → take a message | Dextr PMS bookings |
| Modify/cancel bookings made elsewhere (website, OTA, front desk) | Take a message | rules.yaml `escalation` |
| Refund amounts on cancel | Danny states the terms from the `cancellation` tiers; the property refunds | rules.yaml `cancellation` |
| Structured deposit / cancellation / pet policies | The hotel's settings in rules.yaml are the truth; getpolicies is free text only | rules.yaml |
| Card payments through the API | Payment links from Dextr's payment provider (Stripe-compatible); the property never sees cards | rules.yaml `payments` (when built) |
| Set rates | Not available (Revenue Management only) | — |
| Door codes | Not available (needs RemoteLock or scraping) | — |

## Rules ResNexus enforces that you can't see in its calendar

The property can set stay restrictions in ResNexus (for example "Friday arrivals need 2 nights") that the calendar
doesn't show: a search for that stay simply returns nothing. When an owner describes such a rule, put it in the
hotel's settings too (e.g. `min_stay.weekdays`) so Danny states it up front, and check it with
`resnexus_get_availability` for a real date. Danny's `check_availability` also tries a night or two longer when a
stay is refused and offers that (`longer_stay`).

## Before telling an owner "yes"

1. Is it something the API does? Use it.
2. Is it a gap Dextr PMS covers (pets, add-ons, gift cards, discounts, finding Danny's bookings, staff tasks)?
   Configure it through the hotel editors (skill `change-hotel-config`).
3. Neither? Say so plainly, offer the closest thing that works (usually a message or a staff task), and offer to
   build it (skill `backend-change`).
4. Test changes on the sandbox hotel only. Never create, change or cancel reservations on a live property.
