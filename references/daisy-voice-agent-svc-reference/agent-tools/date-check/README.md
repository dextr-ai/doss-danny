# Date check

`POST /agent-tools/date-check` tells an agent whether a guest can book a date, and optionally a time,
at a venue such as a restaurant, spa or event space. The answer comes from that property's Google Sheet.
The endpoint **only checks**. Booking still goes through the caller's usual flow, for example
`takeMessage_prod` on voice.

Why: on Oct 28 the Henderson voice agent booked Halloween even though its prompt said the restaurant was closed.
Offline replays showed that prompt rules alone don't stop this. When a tool answers "blocked" with a reason,
the agent tells the guest correctly every time.

## One sheet per property

| Tab | Columns | Notes |
|-----|---------|-------|
| **Settings** | `key`, `value` | Rows `venue_name` (the name the agent says) and `timezone` (IANA, e.g. `America/New_York`). |
| **Hours** | `day`, `service`, `open`, `close` | One row per sitting. A weekday with no row is closed. `close` is the last bookable time. |
| **Blocked** | `from_date`, `to_date`, `from_time`, `to_time`, `reason`, `notes` | Leave both times empty to block the whole day. Leave `to_date` empty for a single day. `reason` is read to the guest after "because…". `notes` is extra detail the agent may share. |
| **Special Hours** *(optional)* | `date`, `service`, `open`, `close`, `notes` | Replaces Hours on that date, e.g. Thanksgiving lunch 12–4 on a day that is normally dinner only. |

- Tab names and headers are not case-sensitive, and the column order doesn't matter.
- Dates can be `2026-11-26`, `11/26/2026` or a real Sheets date. Times can be `17:00`, `5 PM` or a real Sheets time.
- See [`example-sheet/`](example-sheet) for one CSV per tab. Import each one as a tab.
- **A single bad row makes the whole sheet unusable.** If that happens, the endpoint answers `CHECK_UNAVAILABLE`
  and lists what is wrong (`"Blocked row 4: from_date "31/12/2026" is not a date"`). This is on purpose:
  skipping the row would quietly reopen a closed date.
- Column headers must be exactly the ones above. A misspelled header such as `start_time` also rejects the sheet,
  because otherwise a part-day block would quietly become a whole-day block.
- A sitting can't run past midnight (`open` must be before `close`). Split it at 23:59 if a venue ever needs that.
- Edits show up within 30 seconds, because Daisy keeps each sheet in memory for 30 seconds.

## Setting up a property

1. Create the sheet with the tabs above.
2. Share it with the service account **`dextr-bot@dextr-ai-20260323.iam.gserviceaccount.com` as Viewer**
   (the same robot Intern and Alfred use).
3. Save the link on the property: `PUT /api/hotel/:id/configuration` with `{"availability_sheet_url": "<link>"}`.
   That is where the link officially lives.
4. Give each agent that takes bookings the tool, with the link from step 3:
   [Vapi](callers/vapi-tool.json), [DeepAgent / Danny text](callers/deepagent-tool.json),
   [Alfred / any HTTP caller](#request).
5. Add the prompt section ([`prompts/booking-date-check.md`](prompts/booking-date-check.md)) to each agent.

Daisy needs the env var `GOOGLE_SERVICE_ACCOUNT` (the robot's JSON key on one line). Without it, every check
answers `CHECK_UNAVAILABLE`.

## Request

```http
POST /agent-tools/date-check
x-api-key: <DAISY key>
Content-Type: application/json

{
  "sheet_url": "https://docs.google.com/spreadsheets/d/<id>/edit",
  "date": "2026-11-13",
  "time": "18:00",
  "day_of_week_said": "Friday"
}
```

`time` (`HH:MM`, 24-hour) and `day_of_week_said` are optional. Vapi tools must send the time as
`requested_time` instead: when the model leaves a body field named `time` out, Vapi fills it with its own
clock (e.g. `"2:55 PM UTC"`), which made every date-only check answer `INVALID_TIME`. `requested_time`
wins over `time` when both are sent. `day_of_week_said` catches the agent converting
"Saturday" into the wrong date. If `sheet_url` or `date` is missing, the answer is `400`. Every other answer is
`200` with a `status`, so the agent always gets an `instruction` it can follow.

## Response

| status | Meaning | Main fields |
|--------|---------|-------------|
| `OPEN` | Bookable. | `hours`, `notes` (special day), `blocked_times` (blocked parts of the day, no time given) |
| `BLOCKED` | Not bookable on that date, or at that time. | `reason`, `notes`, `say_to_guest`, `next_open_dates`, `next_open_same_weekday` |
| `OUTSIDE_HOURS` | The date is open, but not at that time. | `hours` |
| `DATE_IN_PAST` / `TIME_IN_PAST` | Already passed, judged in the venue's time zone. | |
| `DAY_DATE_MISMATCH` | The guest said a weekday that the date isn't. | |
| `INVALID_DATE` / `INVALID_TIME` | Not a real date, or not a `HH:MM` time. | |
| `CHECK_UNAVAILABLE` | The sheet can't be read (not shared, wrong link, bad rows, no key). | `problems`. The agent must not guess. |

Every answer has an `instruction` for the agent. A `BLOCKED` answer also has `say_to_guest`, the exact sentence
to say: offline evals showed models get weekdays wrong when they paraphrase, and they invent dates beyond a
short list.

```json
{
  "status": "BLOCKED",
  "venue_name": "Harvey's",
  "date": "2026-11-12",
  "spoken_date": "Thursday, November 12th",
  "reason": "we have a private wedding",
  "notes": "Bar stays open",
  "next_open_dates": [{ "date": "2026-11-15", "spoken": "Sunday, November 15th", "hours": "brunch 10 AM to 1 PM" }],
  "next_open_same_weekday": [{ "date": "2026-11-19", "spoken": "Thursday, November 19th", "hours": "dinner 5 PM to 8 PM" }],
  "say_to_guest": "I'm sorry, we can't take a reservation on Thursday, November 12th, because we have a private wedding. ...",
  "instruction": "Tell the guest say_to_guest in your own words but keep every day and date exactly as written. ..."
}
```

## Trying it locally

```bash
cd websocket-server
GOOGLE_SERVICE_ACCOUNT="$(cat key.json | tr -d '\n')" npm run dev
curl -s localhost:<port>/agent-tools/date-check -H "x-api-key: <a DAISY_INBOUND_API_KEYS key>" \
  -H 'Content-Type: application/json' \
  -d '{"sheet_url":"https://docs.google.com/spreadsheets/d/<id>/edit","date":"2026-11-26","time":"12:30"}'
```
