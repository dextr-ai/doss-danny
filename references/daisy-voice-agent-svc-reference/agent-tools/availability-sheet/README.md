# Availability sheet (read / write)

Lets an agent that acts for one hotel (Doss) change that hotel's availability sheet, the Google Sheet the
[date check](../date-check/README.md) answers guests from: closures, part-day closures, special days, weekly hours.

## Who may call it

- `Authorization: Bearer <Core JWT>`. The route is token-scoped (`/agent-tools/availability-sheet` in
  `route-uses-auth-core.ts`), so `authMiddleware` takes the hotel from the token's `businessEnts`.
- The sheet is always the one saved as that hotel's `hotel_configurations.availability_sheet_url`, so the caller
  doesn't need to send a link. `sheet_url` is optional; when sent, it must be a Google Sheets link (`400` otherwise) and that sheet. Another sheet, a hotel
  with no saved sheet, or a token without a hotel gets `403`. A chat for one hotel can never touch another
  hotel's sheet.
- Not `x-api-key`: the guest-facing agents keep using `POST /agent-tools/date-check` and never write.

## Endpoints

| Endpoint | Body | Answer |
|---|---|---|
| `POST /api/agent-tools/availability-sheet/read` | `{ sheet_url? }` | `200 { sheet_url, tabs: { Settings, Hours, Blocked, "Special Hours" } }`, each tab as rows of the text shown in the sheet, header row first. |
| `POST /api/agent-tools/availability-sheet/write` | `{ sheet_url?, tab, rows }` | Replaces the **whole** tab with `rows` (header row first). `200 { ok: true, tab, rows_written, previous_rows, message }`. `422 { ok: false, problems }` when the sheet would no longer parse; nothing is saved. `400` for an unknown tab, `502` when Google refuses or doesn't answer. |
| `POST /api/agent-tools/availability-sheet/date-check` | same as the date check (`sheet_url` optional), plus `fresh: true` | The date check against the hotel's own sheet. `fresh` skips the 30-second cache, so an agent can test its own edit right away. |

## Safety

- A write is checked with the same parser as the date check before anything is sent to Google, so a bad row can
  never reach guests. Rows with formulas (an undo of `previous_rows`) have no value until Google works them out, so
  they are checked by the read-back instead, which puts the old rows back if they don't parse.
- The tab is replaced in one Google call (new rows from A1, blanks over anything left from the old rows), so a
  failure can't leave it half-cleared. Values go in as a person would type them (`USER_ENTERED`).
- After saving, the tab is read back the way the date check reads it. Sheets can store typed text differently
  (dates and times follow the sheet's locale); if the stored tab doesn't parse, the old rows are written back and the
  answer is `422`. If that undo itself fails, the answer is `502` with `previous_rows` and a message to write them back.
- If the read-back itself fails, the answer is `502` with `previous_rows` and a message that the rows **were saved**
  but not checked (run a fresh date check; write `previous_rows` back if it's wrong).
- The undo only runs if the tab still holds this write; if another edit landed in between, nothing is undone (`502`).
- Writes to one sheet run one at a time on each server.
- If Google doesn't confirm the write (a timeout), it may still have been applied: the answer is `502` with
  `previous_rows` and a message to read the sheet before retrying. Only a refusal (not shared, not found) says nothing
  was saved.
- `previous_rows` is the tab as it was, with formulas kept as formulas (and literal `=...` text kept literal); writing
  it back undoes the change.
- A write holds at most 1000 rows of 26 cells (`400` otherwise).
- Error logs carry only the sheet id and the error's kind, never the rows.
- After a write, cached copies of the sheet are dropped; guest-facing date checks see the change within 30 seconds.

## Setup per hotel

1. Share the sheet with the `GOOGLE_SERVICE_ACCOUNT` robot (`dextr-bot@dextr-ai-20260323.iam.gserviceaccount.com`)
   as **Editor** (the date check alone needs only Viewer).
2. Save the sheet link as the hotel's `availability_sheet_url` (hotel configuration).

KPIs: `agent_tools.availability_sheet.{written, write_refused, write_failed, access_refused}` (refusals include an unknown or missing tab), and `agent_tools.google_sheets.request` per Google Sheets call.
Code: `websocket-server/src/{router/api/availabilitySheetRouter.ts, controller/protected/availabilitySheetController.ts, services/agentTools/availabilitySheet/}`.
