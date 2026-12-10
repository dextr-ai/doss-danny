---
name: staff-tasks
description: "The team's job list in Dextr PMS: what ResNexus can't take by API (pet fees, stay discounts, extras, gift cards, unpaid deposits). Use for \"what's open?\", \"done with 12\", or changing which jobs are created and their wording."
---

# Jobs for the team

ResNexus has no API for pet fees, discounts, add-ons or gift cards, so when Danny sells or books one of these,
Dextr PMS creates a **job** for the team to do it by hand in ResNexus (skill `resnexus` has the full list).

| Job | Created when |
|---|---|
| pet_fee | Danny books a room with pets (one per reservation); replaced when the booking changes |
| stay_discount | a booking gets a length-of-stay discount |
| add_on | a guest asks for an extra (late check-out, firepit kit…) |
| gift_card | a guest buys a gift card |
| unpaid_deposit | a deposit link expires unpaid (setting `payments.unpaid_deposit`) |

When a booking is changed, open jobs are replaced with the new amounts; if the team had already done one, the new
job says to replace what they added. Cancelling a booking or an order cancels its open jobs. Paid links add
"Paid online" to the job.

## Staff using DOSS

- "What's open?" → `dextr_list_tasks` (status open). Show id, the job, and when it came in; group by type if long.
- "Done with 12" / "I added the pet fee for 145630" → `dextr_complete_task` with the id and who did it (ask their
  name once). No approval needed: it's the team's own bookkeeping and can be reopened (`dextr_reopen_task`).
- "What did we do last week?" → `dextr_list_tasks` status done.

## Owners changing the jobs

The `staff_tasks` setting (rules.yaml) holds, per kind, `create` (true/false) and `text` (the wording, with
placeholders {booking} {confirmation} {amount} {pets} {nights} {percent} {item} {quantity} {guest} {phone}
{outcome}). Change it like any setting (the settings editor, then `apply_change`): the internal SOP topic about the team's jobs shows it with
`{{explain.staff_tasks}}` (skill `sop`), so it updates itself; edit the topic's text only if what it says in words changes. Turning a kind off means nobody is reminded to do it in ResNexus: say so to the owner.
