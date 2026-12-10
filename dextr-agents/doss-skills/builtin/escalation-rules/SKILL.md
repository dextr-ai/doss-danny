---
name: escalation-rules
description: Change when Danny takes a message or escalates (group bookings, wedding blocks, OTA modifications, specific topics), and block numbers.
---

# Escalation in rules.yaml

```yaml
escalation:
  group_booking: { rooms_over: 5, action: take_message }   # enforced by check_availability
  situations:                                               # rendered into Danny's prompt
    - { when: "Wedding blocks or event room blocks", action: take_message }
    - { when: "Restaurant reservations", action: take_message }
blocklist: ["+15551234567"]                                 # E.164; Danny refuses to help these callers
closures:
  - from: "2027-01-05"
    to: "2027-03-15"
    reason: Closed for winter
    cross_sell: [{ name: Sister Lodge, phone: "555-0100", website: sisterlodge.com }]
min_stay:
  default_nights: 1
  ranges: [{ from: "2027-12-24", to: "2027-12-31", nights: 2, note: Holiday week }]
```

Closure dates are **nights**: `from` is the first night closed, `to` is the last night closed (inclusive). A guest can check out on the day after `to`, and check in again that day. Example: closed nights March 8-14 → `from: 2027-03-08, to: 2027-03-14`; check-ins reopen March 15.

`action`: `take_message` (save a message for the team), `transfer` (put the caller through live, per the `transfer` setting; outside its hours Danny takes a message), `refuse` (politely decline).

# Live transfers (`transfer` setting)

Which situations Danny may put through live (`situations: [{id, when}]`), and **schedule rules**: each rule has
`days` or `dates`, `start`–`end` in hotel time (an end before the start runs overnight) and the `phone` to ring. The
first matching rule wins, so **different managers at different times** are just several rules. `blackout_dates` never
transfer. Outside every rule Danny takes a message. A rule can have a `name` (who answers, e.g. "Sarah"); to have Danny say it,
set `intro_message` to use {name} ("One moment, I'm putting you through to {name}."): it becomes the matching rule's
name, or "a member of our team".

# Blocking a number (`blocklist`)

A number on the block list is declined **before Danny answers**: the phone system plays a short refusal and ends
the call, and Danny's tools refuse to work for that number even if a call gets through. Explain exactly that to the
owner (it isn't a note Danny reads). Numbers in E.164 (+18015550199). Ask whether the caller uses other numbers.

Not supported yet (say the Dextr team needs to build it, or offer to: skill `backend-change`): "caller called 3
times" conditions, email, Slack routing of messages. Text messages (SMS) exist.
