# Cloudbeds door codes

`POST /daisy/reservation/door-code` returns a guest's door code. For a Cloudbeds hotel whose `door_lock_config.source_of_truth` is `daisy`, the code is read from Cloudbeds, RemoteLock is not involved, and a code is only given to a caller whose caller ID is on a stay covering today (section 3). Every other hotel, including Cloudbeds hotels without that setting, keeps the RemoteLock path in the main `README.md`.

The Alfred route (`/alfred/door-code`) uses the same Cloudbeds resolver with its own reservation lookup; see [`cloudbeds-door-code-flow.md`](cloudbeds-door-code-flow.md).

---

## 1. Configure a hotel

Set `hotel_configurations.door_lock_config` (jsonb):

```json
{ "source_of_truth": "daisy", "door_lock_custom_field": "<shortcode>" }
```

| Key | Value | Effect |
|---|---|---|
| `source_of_truth` | `"daisy"` | Turns this branch on. Any other value, or no `door_lock_config`, keeps RemoteLock. |
| `door_lock_custom_field` | the custom field's **shortcode**, not its display name | The reservation custom field read when the Door Lock API has no code. Leave it out if the hotel only uses the Door Lock API. |

- The hotel also needs `pms_provider = cloudbeds` and a live Cloudbeds token in `external_auth_config.apiToken`.
- The same keys drive `/alfred/door-code`, so setting `source_of_truth` to `daisy` switches that route to Cloudbeds as well. With `guest_verification = sms_code` (section 9) that route refuses with a `403` instead, since it has no call session to tie the check to.
- Point `door_lock_custom_field` at the field that holds the code, not at neighbouring fields such as a guest-portal link.

### Finding the custom field shortcode

The shortcode is the field's stable internal code. The label staff see (e.g. "Check In Code") is its name, and it is not what we match on.

- **From a reservation (most reliable).** Call `GET https://api.cloudbeds.com/api/v1.3/getReservation?propertyID=<propertyID>&reservationID=<reservationID>` for a booking that has the field filled in. In `data.customFields[]`, find the entry whose `customFieldName` is the field you want and copy its `shortcode`. This only needs `read:reservation`, which Daisy's token already has.
- **List every field.** `GET /api/v1.3/getCustomFields?propertyID=<propertyID>` returns each field's `name` and `shortcode`. It needs the `read:customFields` scope.
- **Cloudbeds UI.** Settings → Guests → Custom Fields. The shortcode is the field's "Internal Field Shortcode", set when the field is created. (Unconfirmed; use the API if you can't find it.)

Only reservation-level custom fields are read, not guest-level ones, and the field must be active (not archived).

## 2. Request

```json
{
  "booking_id": "4KX2B7Q9",
  "session_type": "CALL",
  "assistant_phone_number": "<hotel assistant number>",
  "caller_phone_number": "+15555550123"
}
```

- `booking_id` is optional. It can be the Cloudbeds reservation ID (a number is fine), an OTA confirmation number (matched through the `sourceReservationId` filter of Cloudbeds' `getReservations`), or Daisy's own `BK...` id. Without it (or blank or `null`), Daisy looks the caller's stay up by the caller ID.
- `guest_name` and `check_out_date` are ignored for these hotels: a name is not checked, the caller ID is.
- `session_type` and the hotel lookup work as for every other hotel on this route. A request without `session_type` is still a `400`.
- The caller ID is the session's caller number for a `CALL` or `SMS` session only. Web chat and other sessions have none, so they always get `caller_id_unavailable`. (With `guest_verification = sms_code` the caller ID isn't used at all, and the request carries the `verification_id` of the text-code check instead: section 9.)

## 3. Who gets a code

A door code opens a guest's room (and, at some hotels, the building), so it is only given to a caller verified on the stay:

1. **Caller ID.** The caller ID must be the `guestPhone` or `guestCellPhone` of a guest on the reservation (the main guest or any other guest). Numbers compare on their last 10 digits, as for the lockbox (`isSamePhone` in `src/lockbox/matching/callerMatch.ts`); a number with fewer than 7 digits matches nothing.
2. **Status.** The reservation must be `confirmed` or `checked_in`. Cancelled, no-show, not-confirmed and checked-out reservations are refused.
3. **Stay window.** Today, in the hotel's timezone, must be on or after the check-in date and on or before the check-out date. A guest arriving after midnight is covered, since their check-in date is still on or before today.

The caller check runs first, so a caller who isn't on the reservation learns nothing about its status or dates.

- **With `booking_id`:** that one reservation is read live from Cloudbeds and must pass all three checks.
- **Without `booking_id`:** Daisy lists the reservations staying today (Cloudbeds `getReservations` with `checkInFrom` = 30 nights ago, `checkInTo` and `checkOutFrom` = today, 100 a page, up to 10 pages), keeps those of this property that pass the three checks, reads each again by id, and checks the fresh copy. Each one that still passes gets its code. If the caller ID is on stays whose main guests have different full names, nothing is returned (`ambiguous_caller`): a number shared that way (an OTA relay or a placeholder number staff typed in) doesn't identify one guest. The agent can then ask for the booking ID. A stay that checked in more than 30 nights ago is only found by its booking ID.

**With `door_lock_config.guest_verification = sms_code`** the caller ID isn't used at all. Instead the caller passes a one-time text-code check on the call first, and the door code is the code of the stay they passed it for. Checks 2 and 3 still apply. Section 9 covers this.

Known limits:

- OTA bookings that carry a relay or masked number, and guests who call from a phone that isn't on the reservation, are refused (`caller_not_on_reservation` or `reservation_not_found`). The agent should transfer them to staff. Hotels that want those callers served can use the text-code check (section 9).
- Caller ID can be spoofed. These checks raise the bar from "knows a booking ID" to "calls from a number on the reservation" (plus the booking ID when one is given), but they don't replace staff judgement for disputed cases.
- No payment check is applied, the same as the RemoteLock branch.

## 4. Flow

1. `RoomReservationController.getDoorCode` loads the hotel. For `pms_provider = cloudbeds` it reads `door_lock_config`; `source_of_truth = daisy` validates the request with `callerIdLookup` (so `booking_id` is optional) and calls `CloudbedsDoorCodeService.getDoorCodes`.
2. Without a caller ID, the answer is `caller_id_unavailable` before Cloudbeds is asked. With `guest_verification = sms_code`, the reservation is instead the one the given `verification_id`'s check passed for on this call, or the answer is `not_verified` (section 9).
3. The reservation(s) are read live from Cloudbeds (`getReservationByIdOrThrow`; without `booking_id`, `getStaysOnDateOrThrow` first). A `BK...` id is mapped to its Cloudbeds id through Daisy's `reservations.external_id`; Daisy's stored dates and status are never used, since they aren't synced on every Cloudbeds change.
4. Each reservation that passes section 3 gets its code from `CloudbedsReservationService.resolveDoorCode(hotel, reservationID, door_lock_custom_field)`: the Door Lock API (a `completed` `access_code` key), then the custom field.
5. `parseDoorCodeText` splits the value into `code` and `door_code_text`.

The whole lookup must finish within 10 seconds. Any Cloudbeds error (or a failure of Daisy's own `BK...` lookup) or the timeout refuses with `reservation_lookup_failed` and is logged. A failure while reading the code itself is logged by `resolveDoorCode` and answered as `no_door_code`.

## 5. Response

Always HTTP 200 once the request is well formed.

```json
{
  "success": true,
  "door_codes": [
    {
      "booking_id": "6098484913491",
      "room": "202",
      "code": "5732",
      "door_code_text": "The 1850 Hotel Room 202: 5732",
      "check_in": "2026-08-01",
      "check_out": "2026-08-05"
    }
  ]
}
```

- `booking_id`: the Cloudbeds reservation ID, whichever id was sent.
- `room`: the assigned room(s), as the reservation lookup reports `room_number` (the number at the end of the room's name, or the whole name), comma-separated for a multi-room reservation; `null` when no room is assigned.
- `code`: when the text ends in a colon and a 3–10 digit PIN, those digits. Otherwise it is the whole text, so nothing is guessed.
- `door_code_text`: the stored text, trimmed. It names the room or door, and it is the thing to read out when `code` is not just digits (for example, a field that lists two codes).
- `check_in` / `check_out`: the stay's dates (`YYYY-MM-DD`). A custom field has no validity window, so no time is implied.
- One entry per verified stay that has a code. Stays without one are left out. No guest name or phone number is ever returned.
- `sms_sent`: only for a hotel with `door_lock_config.code_sms` on, and not with `guest_verification = sms_code` (there the caller ID was never checked, so nothing is texted to it). On a `CALL`, the codes are also texted to the caller ID, which this route has already checked is a guest's phone on the reservation: `true` once Twilio accepted the text, `false` when none was sent. Each code is a line such as `Room 202: door code 5732`, then the hotel's `instructions`. Rules, wording and KPIs: "Texting the code to the caller" in [`README/lockbox/dropbox-excel-lockbox.md`](../lockbox/dropbox-excel-lockbox.md).

Refusals:

```json
{ "success": false, "reason": "caller_not_on_reservation" }
```

| `reason` | When |
|---|---|
| `caller_id_unavailable` | The session has no caller ID (not a call or SMS, or a blank or too-short number) |
| `reservation_not_found` | With `booking_id`: Cloudbeds has no such reservation for this property (or a `BK...` booking never reached Cloudbeds). Without: no live stay covering today has a guest with the caller ID |
| `caller_not_on_reservation` | The booking's reservation has no guest whose phone or cell phone is the caller ID |
| `ambiguous_caller` | Without `booking_id`: the caller ID is on stays of different main guests |
| `reservation_not_active` | The booking's reservation is cancelled, a no-show, not confirmed or checked out |
| `not_in_stay_window` | Today is before the booking's check-in date or after its check-out date |
| `no_door_code` | The stay is verified, but Cloudbeds holds no code for it |
| `reservation_lookup_failed` | Cloudbeds or Daisy's booking lookup failed, or the lookup took more than 10 seconds |
| `not_verified` | `guest_verification = sms_code` only: no `verification_id` (or a blank or unknown one, or one from another call), that check hasn't passed, or it passed more than 30 minutes ago (section 9) |

The agent prompt should turn every refusal into an apology and a transfer to staff; for `reservation_not_found` or `ambiguous_caller` without a booking ID, it can first ask for the booking ID.

## 6. KPIs and logs

| Stat | Constant | Emitted when |
|---|---|---|
| `cloudbeds.door_code.resolved` | `KpiStat.CloudbedsDoorCodeResolved` | At least one code returned |
| `cloudbeds.door_code.not_found` | `KpiStat.CloudbedsDoorCodeNotFound` | `no_door_code` |
| `cloudbeds.door_code.refused` | `KpiStat.CloudbedsDoorCodeRefused` | Any other refusal except a lookup failure |
| `cloudbeds.door_code.lookup_failed` | `KpiStat.CloudbedsDoorCodeLookupFailed` | `reservation_lookup_failed` |

All use `contextName: 'CloudbedsDoorCodeService.getDoorCodes'` and `clientId` = the assistant phone number. Logs carry the hotel id, the lookup type (`booking_id`, `caller_id` or, after the text-code check, `text_code`), the booking id sent (for `text_code`, the verified reservation id), the Cloudbeds reservation ids and the reason, never a guest name, phone number or code. `caller_not_on_reservation` and `ambiguous_caller` are logged as warnings.

## 7. Code map

| Piece | Location |
|---|---|
| Route | `src/router/roomReservationRouter.ts` (`/reservation/door-code`) |
| Controller branch | `RoomReservationController.getDoorCode` |
| Caller and stay checks | `src/cloudbeds/services/doorCodeService.ts` (`CloudbedsDoorCodeService`) |
| Phone matching, Cloudbeds status rule | `src/lockbox/matching/callerMatch.ts`, `src/lockbox/services/lockboxStayService.ts` (shared with the lockbox) |
| Stays on a date | `CloudbedsReservationService.getStaysOnDateOrThrow` |
| Resolver (shared with Alfred) | `CloudbedsReservationService.resolveDoorCode` |
| Text parsing | `src/cloudbeds/utils/parseDoorCodeText.ts` |
| Config type | `DoorLockConfig` in `src/types/hotelConfiguration.ts` |
| Tests | `doorCodeService.test.ts`, `roomReservationController.getDoorCode.test.ts`, `getArrivalsOrThrow.test.ts`, `validateGetDoorCodeRequestParams.test.ts`, `parseDoorCodeText.test.ts` |

## 8. Testing locally

1. From `websocket-server/`, run `npm run dev` (port from `PORT` in `.env`).
2. `POST http://localhost:<PORT>/daisy/reservation/door-code` with the body above, from a `CALL` session whose caller number is a guest's phone on a test reservation staying today.
3. The hotel needs `pms_provider = cloudbeds`, a Cloudbeds token in `external_auth_config`, and `door_lock_config` set as in section 1.

## 9. Text-code check instead of caller ID (`guest_verification = sms_code`)

Gather Hospitality's lockout procedure doesn't trust caller ID. Staff confirm the name on the reservation, then text a one-time 6-digit code to the mobile number on the reservation in Cloudbeds, never to a number the caller gives, and the guest reads it back. If the code is wrong twice, there's no mobile number, or the text doesn't arrive, the manager on duty takes over. Daisy does the same for hotels that set:

```json
{ "source_of_truth": "daisy", "door_lock_custom_field": "<shortcode>", "guest_verification": "sms_code" }
```

`guest_verification` is `caller_id` (the default; missing, null or unknown mean the same) or `sms_code`. It has no effect unless the hotel is on Cloudbeds with `source_of_truth = daisy`. The hotel also needs an `sms_number` and a `twilio_configuration`, or every send answers `sms_failed`. The config validator doesn't check these, so check them when switching a hotel on.

### Flow on a call

1. The agent finds the reservation as usual (for example by name and check-out date) and asks for the caller's first and last name.
2. `POST /daisy/guest-verification/send` with `{ booking_id, customer_name }` (plus the usual `session_type`, `assistant_phone_number` and `caller_phone_number`). `booking_id` is the Cloudbeds reservation id, an OTA confirmation number or Daisy's `BK...` id. An id that only looks like a `BK...` id (Cloudbeds ids can start with BK) is asked of Cloudbeds when Daisy doesn't know it. Daisy reads the reservation live from Cloudbeds and checks, in this order:
   - the name is a guest on it (any guest: the same name, or one speech-to-text could have heard for it, under `isSpokenNameMatch` in `src/lockbox/matching/callerMatch.ts`: a few letters off, a syllable dropped such as "Velace" for "Lovelace", or the same sound such as "Steven" for "Stephen"; the first name must agree with the guest's, so a last name alone never matches);
   - its status and dates (checks 2 and 3 of section 3);
   - it has a mobile number to text: that guest's cell phone or phone, else the main guest's. A number stored without the country code (`828-555-0123`) is read as a number in the hotel's country. The hotel's own numbers and numbers from other countries are never texted;
   - no check for it failed recently (the lock runs until 70 minutes after that code was sent, so at least an hour after the failure), and fewer than 3 codes went out for it in the last hour.

   Then it texts the code from the hotel's SMS number. The text is written for someone who may not be the caller, and it puts the purpose before the digits: `<Hotel>: someone contacting us asked for your room's door code. If that's you or someone in your party, give us this code in that conversation: 482913. If not, ignore this text and don't share the code. Never give it to anyone who calls or texts you asking for it. It expires in 10 minutes.` (Hotels without a texting agent get the usual "please do not reply" line after it.) The answer is `200 { success: true, verification_id, expires_in_minutes: 10, replaces_earlier_code }` and never includes the number texted.
3. The guest reads the code back. `POST /daisy/guest-verification/check` with `{ verification_id, code }`. The id is accepted in capitals, with spaces or without dashes, as an agent may copy it. Everything but digits in `code` is ignored, and a voice tool may send it as a number. Codes never start with 0, so a number keeps all 6 digits. The answer is:
   - `200 { success: true }`;
   - `{ success: false, reason: "incomplete_code", attempts_left }` when what's left isn't 6 digits. No try is used; ask for all 6 digits again;
   - `{ success: false, reason: "replaced_code", attempts_left }` when it's the code of an earlier text on this call for the same reservation. No try is used; ask for the code in the newest text;
   - `{ success: false, reason: "withdrawn_code", attempts_left }` when it's the code of a later text whose send failed but which arrived anyway. No try is used; ask for the code in the earlier text, which still works;
   - `{ success: false, reason: "wrong_code", attempts_left: 1 }` after the first wrong code, and `too_many_attempts` after the second. After that even the right code no longer passes, and the manager takes over.
4. `POST /daisy/reservation/door-code` with the same `verification_id`. The reservation is the one the check passed for, and `booking_id` and the caller ID are ignored. Without the id, or before the check passed, the answer is `not_verified`. The stay's status and dates are checked again, and the answer is the same as in section 5, without `sms_sent`: the code is read out, never texted to the caller ID, which this mode doesn't check.

5. Optional: `POST /daisy/guest-verification/send-door-code` with the same `verification_id` sends the door code in writing (see "Door code by text or email" below). The read-out in step 4 doesn't change.

**Asking for another code on the same call** ("I didn't get the text"): `/send` again, and use the new `verification_id` from then on. The new code replaces the earlier ones (`replaces_earlier_code: true`) and keeps the check's count of wrong codes, so a new code never brings new tries. If the guest then reads out the earlier text's code, the answer is `replaced_code` and no try is used; the earlier id itself answers `expired`. If the new text fails to send, there's no new id: keep the earlier one, whose code still works.

### Code by email instead of text (`door_lock_config.email_enabled`)

Some guests can't get the text: a phone abroad without roaming, or a number from another country, which Daisy never texts (a `+44` mobile at a US hotel answers `no_mobile_on_reservation`). For hotels that also set

```json
{ "guest_verification": "sms_code", "email_enabled": true }
```

`/send` takes `channel: "email"` (`"sms"` is the default; blank, missing or `null` mean the same, and capitals are fine; anything else is a `400`). The code then goes to the guest email on the reservation: that guest's email, else the main guest's, else the reservation's own `guestEmail`, the first that is an email address. Never an address the caller gives. Everything else is the same as for a text: the name check first, the stay checks, the 10 minutes, the 2 tries, the replacement rules (an emailed code replaces a texted one on the same call and keeps its count of wrong codes, and the other way round), and the hourly limits, which count texts and emails together. `/check` doesn't change. The answer has `channel: "email"` and, like a text's, never says where the code went: the caller hasn't passed the check yet.

The email mirrors the text. From: the hotel's name, at `SES_FROM_EMAIL`. Subject: `<Hotel>: your verification code` (never the code: the email service logs subjects). Body, as plain text and simple HTML:

> \<Hotel\>: someone contacting us asked for your room's door code.
>
> If that's you or someone in your party, give us this code in that conversation:
> 482913
>
> It expires in 10 minutes.
>
> If not, ignore this email and don't share the code. Never give it to anyone who calls, texts or emails you asking for it.
>
> This is an automated message — please do not reply.

SES must accept the email within 5 seconds, or the answer is `email_failed` and that code never works, as for a text. Without `email_enabled: true`, `channel: "email"` answers `channel_not_enabled` before anything is read.

### Door code by text or email (`/send-door-code`)

After a passed check, the agent can also send the door code in writing, for a guest who wants it in hand at the door:

`POST /daisy/guest-verification/send-door-code` with `{ verification_id, channel?, customer_name? }` (plus the usual `session_type`, `assistant_phone_number` and `caller_phone_number`).

- `verification_id`: the one this call passed `/check` with. A check that wasn't passed, ran out of tries, was passed on another call, or was passed more than 30 minutes ago answers `not_verified`, and nothing is read or sent.
- `channel`: `sms` (the default) or `email` (needs `email_enabled: true`, else `channel_not_enabled`).
- `customer_name` (optional): when it's a guest on the reservation, that guest's own mobile or email is tried before the main guest's, as for the check's code. Otherwise the main guest's (and for email the reservation's `guestEmail`).

The door code is the one step 4 reads out, from `CloudbedsDoorCodeService` with the same status and date checks, so its refusals pass through (`reservation_not_active`, `not_in_stay_window`, `no_door_code`, `reservation_lookup_failed`). A text uses the code-text wording (`<Hotel>: here is your door code.` / `Room 202: door code 5732` / the `code_sms.instructions`, if any / `Enjoy your stay!`). An email has the same lines and instructions, `If you didn't ask for this, ignore this email. Never share the code with anyone who calls, texts or emails you asking for it.`, and the do-not-reply line, under the subject `<Hotel>: your door code`.

It answers `200 { success: true, channel, sent_to, door_codes_sent }`. `sent_to` is masked so the agent can say where it went: `l•••@laura2.com` (first letter and the domain) or `•••1234` (last 4 digits). The code itself is never in the answer or the logs. At most 3 sends an hour per reservation and per call (`too_many_codes`); failed sends count. This limit is kept in the server's memory, so each running task counts its own and a deploy resets it.

### Parking registration link (`send: "parking_link"`)

Gather's hotels with vehicle registration (The 1850, The Haven, The Windmoor) send a registration link in their arrival texts and boot or tow unregistered cars. A guest who lost the text asks the agent for it. Gather doesn't want the link given to anyone who calls, so the agent never reads, spells or writes it: after the door-code check above, Daisy sends it to the guest's own mobile or email on the reservation. For hotels that set

```json
{ "guest_verification": "sms_code", "parking_registration_url": "https://www.1850boone.com/guest-parking" }
```

`POST /daisy/guest-verification/send-door-code` with `send: "parking_link"` (`door_code` is the default, also for blank; anything else is a `400`) sends the link instead of the door code. There is no separate check type: the guest passes the ordinary door-code check, so a passed check never opens more than the door-code check already does. Everything else is as for the door code: the same `verification_id`, `channel`, `customer_name`, contact, limits (the 3 sends an hour are shared with door-code sends) and refusals, except:

- A hotel without a link answers `no_parking_link` before anything is read.
- No door code is read, so `no_door_code` doesn't apply. The stay is read again and must be live and cover today (`reservation_not_active` / `not_in_stay_window`), so a check passed for an invoice never opens the link.
- The text is `<Hotel>: here is the link to register your vehicle for parking during your stay: <link>` / `Enjoy your stay!` (with the do-not-reply line at hotels without a texting agent); the email's subject is `<Hotel>: your parking registration link`.
- It answers `200 { success: true, channel, sent_to, door_codes_sent: 0, parking_link_sent: true }`, never the link, so the agent can't read it out. KPIs `door_lock.parking_link_delivery.sent`, `.refused`, `.failed`.

`parking_registration_url` must be an https link (at most 500 characters; `null` removes it). A stored value that isn't one counts as no link. The Manor and The Getaway have no registration (a garage and a dashboard card), so they leave it unset.

### In the text agent's conversations (`door_lock_config.text_session_types`)

The same check can run in the text agent's conversations (Danny Text: SMS, web chat and email sessions), for hotels that list those session types:

```json
{ "guest_verification": "sms_code", "email_enabled": true, "text_session_types": ["SMS", "CHAT"] }
```

`text_session_types` is a list of `SMS`, `CHAT` and `EMAIL`. Missing, `null` or `[]` mean calls only, which is how every hotel works until it opts in. A call (`CALL`) always may; any other session type (`WEB`, `EXTERNAL`) never may. In a session that isn't allowed, `/send`, `/check` and `/send-door-code` answer `not_enabled` before anything is read, and the log line has the `sessionType`. Taking a type off the list stops checks already under way in such sessions at their next step.

In an allowed text session:

- `/send` and `/check` work exactly as on a call: the code goes only to the mobile number or email on the reservation (`channel`), never to an address or number typed in the conversation, under the same name check, limits and lock. The guest types the code back in the conversation. "Per call" limits count per session: an SMS or email conversation keeps one Daisy session, so they count across its messages. The text agent's tools send the usual `caller_phone_number` (the texting number, the web-chat id or the email conversation id), `session_type` and `assistant_phone_number`.
- The door code goes only by `/send-door-code`, to the guest's own mobile or email on the reservation. `POST /daisy/reservation/door-code` answers `200 { success: false, reason: "send_in_writing" }` to every SMS, web-chat or email session at these hotels, with or without a passed check, and reads nothing: the conversation is stored, shown to staff, and passed through the text agent's model and logs, so the code is never put in it.
- An SMS session's texting number is not treated as caller ID here: these hotels don't use caller ID, and the code check runs even when the texting number is the one on the reservation.

### Who may set a destination

Nobody. Codes only ever go to a contact on the Cloudbeds reservation. A request to `/send` or `/send-door-code` with a non-blank field that names a destination (any field with `email` in its name, or `to`, `recipient`, `destination`, `send_to`, `address`, `phone`, `phone_number`, `mobile`, `mobile_number`, `cell_phone`, `guest_phone`, `guest_mobile`, `recipient_phone`, `number`) answers `destination_not_allowed` before anything is read, and the field's name (never its value) is logged. The session's own `caller_phone_number` and `assistant_phone_number` aren't destinations. So a voice tool for these routes must not have an email or phone property.

### Rules

| Rule | Value |
|---|---|
| A code can be read back for | 10 minutes |
| Wrong codes allowed | 2 per check, counted across the codes sent on one call for one reservation |
| After a failed check | no new code on that call, or for that reservation on any call, for at least an hour after the failure (`verification_failed`): the manager on duty takes over |
| Codes per reservation, across calls | 3 an hour |
| Codes per call, across reservations | 3 an hour |
| A passed check opens door codes for | 30 minutes, on the same call (session) only |
| Twilio must accept the text within | 5 seconds; otherwise `sms_failed`, and that code never works even if the text arrives later. Failed texts still count toward the hourly limits |
| SES must accept the email within | 5 seconds; otherwise `email_failed`, as for a text |
| Door code in writing (`/send-door-code`) | 3 sends an hour per reservation and per call, within 30 minutes of the passed check |

A check belongs to the Daisy session that started it and needs its `verification_id`. Only the conversation that sent the code ever sees that id. That matters because Daisy finds the session by caller number, so two calls from one (possibly spoofed) number at the same time share a session; the id is what keeps one from using the other's check. The code itself is never stored: the `guest_verifications` table (migration 159) keeps an HMAC-SHA256 of the id and code, keyed from `ENCRYPTION_SECRET`, so reading the table doesn't reveal any code. Without `ENCRYPTION_SECRET`, both routes answer `verification_unavailable`.

### Refusals (`200 { success: false, reason }`)

| `reason` | Route | When |
|---|---|---|
| `not_enabled` | all | The hotel isn't on Cloudbeds with `source_of_truth = daisy` and `guest_verification = sms_code`, or the session is neither a call nor a text session listed in `text_session_types`. Nothing is read or written |
| `send_in_writing` | door-code | An SMS, web-chat or email session: the code is only sent with `/send-door-code`. Nothing is read |
| `channel_not_enabled` | send, send-door-code | `channel: "email"` without `door_lock_config.email_enabled: true`. Nothing is read |
| `destination_not_allowed` | send, send-door-code | The request named where to send the code. Nothing is read |
| `reservation_not_found` | send | Cloudbeds has no such reservation for this property |
| `guest_not_on_reservation` | send | No guest on the reservation has that name. Checked before the stay, so a stranger learns nothing about its status, dates or earlier checks |
| `reservation_not_active` / `not_in_stay_window` | send | As in section 5 |
| `no_mobile_on_reservation` | send, send-door-code | Neither the guest nor the main guest has a number that can be texted. Gather: offer email if the hotel has it on, else the manager on duty takes over |
| `no_email_on_reservation` | send, send-door-code | `channel: "email"`, and neither the guest, the main guest nor the reservation has an email address. Gather: the manager on duty takes over |
| `verification_failed` | send | A check on this call, or for this reservation, ran out of tries recently: until 70 minutes after that code was sent, so at least an hour after the failure. Gather: the manager on duty takes over |
| `too_many_codes` | send, send-door-code | Already 3 codes (or 3 door-code sends) this hour for the reservation, or on this call |
| `sms_failed` | send, send-door-code | No SMS number or Twilio configuration, or Twilio refused or timed out |
| `email_failed` | send, send-door-code | SES refused the email or timed out |
| `reservation_lookup_failed` | send, send-door-code | Cloudbeds failed, or took more than 10 seconds |
| `not_verified` | send-door-code | No check passed on this call with that id in the last 30 minutes |
| `reservation_not_active` / `not_in_stay_window` / `no_door_code` | send-door-code | As in section 5: the stay is checked again |
| `no_parking_link` | send-door-code | `send: "parking_link"` at a hotel without `door_lock_config.parking_registration_url`. Nothing is read |
| `verification_not_found` | check | No check with that id was started on this call at this hotel |
| `expired` | check | More than 10 minutes since the code was sent, the text failed, or a newer code replaced it |
| `incomplete_code` | check | Not 6 digits; no try is used |
| `replaced_code` | check | The code of an earlier text on this call for the same reservation; no try is used |
| `withdrawn_code` | check | The code of a later text on this call whose send failed; no try is used |
| `wrong_code` | check | Not the code that was texted; `attempts_left` tells the agent how many tries remain |
| `too_many_attempts` | check | Two wrong codes |
| `verification_unavailable` | send, check | `ENCRYPTION_SECRET` is not set |

A missing `booking_id`, `verification_id` or `code`, a `customer_name` on `/send` that isn't a first and last name, or a `channel` other than `sms` or `email`, is a `400`.

Twilio accepting a text isn't proof that it arrived: a carrier can still drop it later, and Daisy only hears that from the guest. That's why "I didn't get it" is answered with another code (up to the limits) and then the manager.

### KPIs and logs

`door_lock.guest_verification.sent`, `.refused` (no code sent, or a code read back that can't be used), `.failed` (Cloudbeds, Twilio, SES, or no `ENCRYPTION_SECRET`), `.passed` and `.wrong_code` (each wrong code, and running out of tries), with `contextName` `GuestVerificationService.sendCode` or `.checkCode` and `clientId` set to the assistant phone number; texts and emails alike (the log line has the `channel`). `/send-door-code`: `door_lock.door_code_delivery.sent`, `.refused` and `.failed` (Cloudbeds, Twilio or SES), `contextName` `DoorCodeDeliveryService.sendDoorCode`. The services log the hotel, session, booking, reservation and verification ids, the channel and the reason of every refusal, never a name, phone number, email address or code (Twilio errors have their digits replaced, SES errors their addresses masked, also in `EmailService`'s own failure log), and the request logger leaves out the request bodies of all three `/guest-verification/` routes. The request logger still logs the door-code route's responses, codes included, as it did before this check existed.

### Known limits

- Daisy finds the session by caller number, so a second conversation from the same number at the same time (a spoofed caller ID) shares the guest's session. Without the guest's `verification_id` it can't pass a check or get a door code. It can, though, send its own code for the same booking (it needs the guest's name and booking id), which retires the guest's code and keeps the count of wrong codes, and then fail it to start the lock. That fails closed: the manager on duty takes over.
- Twilio accepting a text isn't proof that it arrived (see above).
- Two sends for one stay at the very same moment can each leave a live code. Each still allows only the tries left.
- SES accepting an email isn't proof that it arrived either: it can land in spam, and an OTA relay address (for example `@guest.booking.com`) may not forward mail from an address the hotel hasn't registered with the OTA.
- The `/send-door-code` hourly limit lives in each task's memory (see above), so with several tasks it's per task, and a deploy resets it. The check itself (3 codes an hour) is stored, so a fresh door-code send always needs a check passed within 30 minutes.

### Rolling it out

Migration 159 runs with the deploy that first carries it: "Deploy dextr-api" runs the migration job when the deployed commit changes `websocket-server/src/migrations/`. That's the merge commit of this change. A deploy of any later commit skips it, so if the merge commit itself isn't deployed, run "Run DB Migration" for that environment.

1. DEV: deploy the merge commit, or run "Run DB Migration" for dev. Confirm the table exists (`\d guest_verifications`). Test on a DEV Cloudbeds hotel.
2. Prod: the same, then confirm the table read-only before switching anything on.
3. Switch a hotel on: set its `door_lock_config` as above, give its voice agent the `/send` and `/check` tools and a door-code tool that sends the `verification_id` the `/send` tool returned (without it, every door-code request gets `not_verified`), and add the lockout steps to its prompt. Never give it the `/alfred/door-code` tool.
4. Email (optional): set `door_lock_config.email_enabled: true`, add a `channel` property (`sms` or `email`) to the `/send` tool, and if wanted a `/send-door-code` tool (`verification_id`, `channel`, optional `customer_name`). No tool may have an email or phone property (`destination_not_allowed`). The prompt: offer email when the guest can't get the text, or on `no_mobile_on_reservation`; say "the email address on your booking", and after `/send-door-code` the masked `sent_to`. Emails go out through SES from `SES_FROM_EMAIL`, which every environment already sets (Daisy doesn't start without it). In an SES sandbox (DEV), only verified addresses receive mail.

Until a hotel is switched on, nothing reads or writes the table.

### Who can use it

- Any Cloudbeds hotel whose door codes come from Cloudbeds (`source_of_truth = daisy`), existing or new, with config only.
- Another PMS needs three pieces: a reservation read that gives guest names, phones, status and dates for `/send`; the controller's Cloudbeds-only configuration load for `/send` and `/check` widened to that PMS (until then both answer `not_enabled`); and the passed check (`verifiedReservationId`) wired into that PMS's door-code or lockbox route. The table, the repository, the limits, the text and the number rules don't depend on the PMS. The lockbox route (`/daisy/lockbox-code`) doesn't use the check today.

### Code map

| Piece | Location |
|---|---|
| Routes | `src/router/roomReservationRouter.ts` (`/guest-verification/send`, `/guest-verification/check`, `/guest-verification/send-door-code`) |
| Controller | `RoomReservationController.sendGuestVerification`, `.checkGuestVerification`, `.sendDoorCodeToGuest`, and the `sms_code` branch of `.getDoorCode` |
| Checks, codes, limits | `src/services/doorLock/guestVerificationService.ts` |
| Door code by text or email | `src/services/doorLock/doorCodeDeliveryService.ts` |
| Which contact, masking | `src/services/doorLock/guestContact.ts`, `src/utils/maskContact.ts` |
| Wording | `guestVerificationSMSTemplate`, `guestVerificationEmailTemplate`, `codeSMSTemplate`, `doorCodeEmailTemplate` in `src/services/messaging/messageTemplates.ts` |
| Email sending | `EmailService.sendEmail` (SES, `SES_FROM_EMAIL`) in `src/services/email/emailService.ts` |
| Destination fields, `channel` | `validateSendGuestVerificationRequestParams`, `validateSendDoorCodeToGuestRequestParams` in `src/utils/validateReservationRequest.ts` |
| Storage | `src/repositories/GuestVerificationRepository.ts`, migration `159_create_guest_verifications_table.ts` |
| Door code after the check | `CloudbedsDoorCodeService.getDoorCodes` with `verifiedReservationId` |
| Alfred route refusal | `AlfredService.getDoorCodeByExternalPartner` |
| Number formats | `textableGuestNumber` in `src/services/doorLock/codeSmsService.ts` |
| Request-body redaction | `SENSITIVE_BODY_URLS` in `src/middleware/requestLogger.ts` |
| Tests | `guestVerificationService.test.ts` (incl. `channel: email`), `doorCodeDeliveryService.test.ts`, `guestCodeEmailTemplates.test.ts`, `maskContact.test.ts`, `emailService.test.ts`, `GuestVerificationRepository.test.integration.ts`, `roomReservationController.guestVerification.test.ts`, the `sms_code` cases in `doorCodeService.test.ts`, `roomReservationController.getDoorCode.test.ts` and `alfredService.getDoorCodeByExternalPartner.test.ts`, `requestLogger.test.ts` |
