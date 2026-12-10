# Loyal guests and "same room as last time"

Gather Hospitality (five Cloudbeds hotels) wants two things from the phone agent:

1. **Loyal guests.** A caller with **3 or more past stays** as the main guest, at **any** of the group's hotels, is welcomed back by first name.
2. **Same room as last time.** When a returning guest asks for the room they had before, the agent looks up the room type of their most recent stay at this hotel instead of guessing.

`POST /daisy/guest/loyalty` answers both, from the caller's **own phone number only** (the call's caller ID or the text's sender). A name or number the caller says is never looked up, so nobody can learn about someone else's stays.

## How the stays are counted

1. Only a full caller number is looked up: a `CALL` caller ID or an `SMS` sender with 10 to 15 digits. Web chat and email sessions have no phone the guest holds, and a hidden caller ID arrives as the stand-in `266696687`, so they get `{ found: false }`.
2. Each hotel is read **in parallel, with its own PMS connection**: this hotel and every hotel in `sister_hotel_ids` (Daisy hotel ids), the way the cross-sell check reads a sister hotel. A group with two Cloudbeds keys (Gather's 1850, Windmoor and Haven share one; the Manor and The Getaway share another) is counted as one group.
3. The PMS lists the stays through the optional PMS method `getStayHistoryByPhone` (`src/pms/types/IPMSReservationService.ts`). Only Cloudbeds implements it today. A hotel whose PMS doesn't is left out with a warning; when this hotel's own PMS doesn't, the route answers `disabled`.
4. **Cloudbeds** (`src/cloudbeds/services/stayHistory.ts`): `GET /getGuestList` on the hotel's own property, as `guestPhone`. Its phone filter matches the stored text **exactly** (a booking Daisy made matched `19108918338` but not `+19108918338` or `9108918338`), so Daisy searches each form Gather's Cloudbeds holds (300 guests, Nov 2026): `+1XXXXXXXXXX` (56%), `XXXXXXXXXX` (34%), `XXX-XXX-XXXX` (7%) and Daisy's own `1XXXXXXXXXX`: 4 searches for a US number, 2 for others. `guestCellPhone` is not searched (filled on 1 guest in 300). Each asks for main guests only, `status=checked_out,checked_in` (or `checked_out` with `include_current_stay: false`), `pageSize=100`. Anonymized guests, rows without a reservation id and any other status are dropped.
5. **One profile, several stays.** The guest list gives one row per guest **profile** (with its latest reservation), and a returning guest's profile can hold several stays. So every profile found (at most 5 per hotel) is listed with `GET /getReservations?guestID=…&includeAllRooms=true`, which gives each stay with its dates and room type. Only reservations where that profile is the **main** guest and the status counts are kept (the `guestID` filter also returns reservations where they were an additional guest).
6. **Rate budget.** Every Cloudbeds request of a lookup waits for one of **3 slots per API key**, shared by every hotel and lookup using that key (Gather's 1850, Windmoor and Haven share one key), so a lookup never bursts into the budget the same call's availability and booking requests need.
7. Reservations are merged per hotel by id, so a stay found by two searches counts once (the copy listed with its dates is kept). Only main-guest stays count.
8. `first_name` is the first word of the guest's first name, only for a **loyal** guest, and only when **every** counted stay has a usable first name and they all agree. A family sharing a number is never greeted by the wrong name, and a stay with no usable name can't vouch for the others. `SARAH` becomes `Sarah`; `Guest123` or an email is no name.

## The last stay

Only on a **call** (`session_type: CALL`) whose request has `include_last_stay: true`. A text's sender is easier to fake than a caller ID, so on SMS the request is answered without it.

- Only stays at **this** hotel count. A stay at a sister hotel is never given.
- The answer is the stay with the latest **check-out date** that is **today or earlier** in the hotel's timezone (not the most recently changed reservation, since editing an old reservation changes it too). A stay the guest is on now, or one still to come, isn't "last time".
- Stays listed with their dates (step 5 above) need no further read. Others (at most 5, most recently changed first) are read with `lookupReservationsById`.
- The answer is **only the room type**: `{ "room_type": "Corner King" }` (`null` if the PMS gave only an id). No dates, room name or room number, and no hotel: the caller is known only by caller ID, which can be faked, so nothing says where or when that guest stayed.
- It is `null` when the caller has no completed stay at this hotel, none could be read, or **the stays aren't all under one usable first name** (the caller may be someone else on a shared phone).

## Speed and failures

- Every hotel gets **4 seconds** to list the stays, and each stay read for the last stay gets 4 seconds again. Its PMS is told to stop **0.5 s** before that (less the time already spent loading the hotel), and Cloudbeds sends no request after that point, so what it found by then still counts: on DEV (Nov 17) the first lookup of a call needed ~3 s per Cloudbeds answer and the three Gather hotels sharing one key ran out of time, which dropped a hotel that had already found the guest. A hotel that fails or still answers too late is left out of the count (logged); when no hotel answers, the caller is `{ found: false, is_loyal: false }` (KPI `guest_loyalty.lookup.failed`) and the agent greets them as usual.
- The count is cached in memory for **10 minutes** per hotel, settings and number, with the last stay once it was found, so asking again in the same call reads nothing. Two lookups at the same moment share one set of searches. A count with a hotel or a search missing (for example a `429`) is kept for **2 minutes** only, so a caller's repeat calls don't search every hotel again while Cloudbeds is slow, but a full count replaces it soon.
- Logs carry hotel ids, counts and the number's last 4 digits only. The guest-list HTTP log masks the phone in the query and logs only the answer's counts, never the names, emails or addresses Cloudbeds sends.

KPIs: `guest_loyalty.lookup.loyal`, `guest_loyalty.lookup.not_loyal`, `guest_loyalty.lookup.failed`, and `cloudbeds.api.get_guest_list` / `_error` per search. The profile listings log `Cloudbeds getReservationsByGuestId` (property and hotel ids only).

## Where the code is

- `src/services/guestLoyalty/loyalGuestService.ts`: `LoyalGuestService`, PMS-neutral. Settings (through `callForwardingConfigurationOf`), the parallel per-hotel search with its time limit, the threshold, the merge, the first-name and shared-phone rules, the last stay and the cache.
- `src/cloudbeds/services/stayHistory.ts`: `readCloudbedsStayHistory` (the Cloudbeds side of `getStayHistoryByPhone`, with injected credentials and client, like `bookedRates.ts`), `guestPhoneLookupVariants`, and the per-key limit (`src/utils/keyedConcurrencyLimiter.ts`).
- `src/cloudbeds/client/CloudbedsClient.ts`: `getReservationsByGuestId` (a profile's reservations with their rooms).
- `src/cloudbeds/client/fetchGuestList.ts`: `GET /getGuestList`, its log masking, and a guard that refuses a query with no phone filter (Cloudbeds would read a blank filter as none and return every guest).
- `src/controller/roomReservationController.ts`: `getLoyalGuest`. The caller number comes from the controller's `callerIdPhone` helper (shared with the door-code, lockbox and guest-contact routes), checked against `CALLER_ID_DIGITS`.
- Settings: `LoyalGuestConfiguration` in `src/types/hotelConfiguration.ts`, validated in `src/validators/hotelConfigurationSchema.ts`.

## Switch it on for a hotel

Per hotel, inside `hotel_configurations.call_forwarding_configuration` (jsonb, so no migration), with the hotel-configuration API:

```http
PUT /api/hotel/<hotel id>/configuration
Authorization: Bearer <admin or superadmin JWT>
Content-Type: application/json

{
  "call_forwarding_configuration": {
    "loyal_guest": {
      "enabled": true,
      "min_stays": 3,
      "sister_hotel_ids": ["<hotel id 1>", "<hotel id 2>", "<hotel id 3>", "<hotel id 4>", "<hotel id 5>"]
    }
  }
}
```

| Field | Required | Meaning |
|---|---|---|
| `enabled` | yes | `true` or `false` (a real boolean). Off: the route answers `{ found: false, is_loyal: false, disabled: true }` without calling any PMS. |
| `min_stays` | no | Stays from which a caller is loyal, 1 to 100. Default 3. |
| `sister_hotel_ids` | no | Daisy `hotels.id` of the group's hotels whose stays count too, at most 10. This hotel's own id may be listed and is skipped, so **one list fits every hotel of the group**. Missing or empty: this hotel only. |
| `include_current_stay` | no | Count a stay the guest is checked in on now. Default `true`. |

Like `business_inquiry_sms`, `loyal_guest` is kept when the forwarding rules are updated, is replaced whole when sent (`"loyal_guest": null` clears just it), and works with call forwarding off.

**Why not the cross-sell list?** `cross_sell_configuration.sister_properties` lists the hotels to *offer* when this one is sold out, nearest first, and is often partial (Gather: The 1850 lists only The Haven). Counting stays needs the whole group, and changing the cross-sell lists would change what the agent offers. So `loyal_guest` names its group itself, by the same Daisy hotel ids, and reads them the same way.

## The route

`POST /daisy/guest/loyalty`, behind `validatePhoneNumber`, `setSessionData` and `apiKeyMiddleware` like every `/daisy` agent tool: `x-api-key`, the caller's number (`caller_phone_number` or `X-Phone-Number`), `assistant_phone_number` or `business_id`, `session_type`, and an active session for that caller. The only other body field is `include_last_stay` (a boolean, or `"true"`/`"false"`; anything else is a `400`). `session_type` must be a known session type (`CALL`, `SMS`, `CHAT`, `WEB`, `EMAIL`, `EXTERNAL`), else `400`.

```json
{ "assistant_phone_number": "+18285550100", "caller_phone_number": "+15555550123", "session_type": "CALL", "include_last_stay": true }
```

A valid request always gets `200`:

| Answer | Meaning |
|---|---|
| `{ "found": true, "is_loyal": true, "first_name": "Sarah", "stay_count": 4, "threshold": 3 }` | A loyal guest. `first_name` can be `null` (stays under different names, or no usable name). |
| `{ "found": true, "is_loyal": false, "first_name": null, "stay_count": 1, "threshold": 3 }` | Has stayed, but fewer than `min_stays` times. |
| `{ "found": false, "is_loyal": false, "first_name": null, "stay_count": 0, "threshold": 3 }` | No counted stay on this number. |
| `{ "found": false, "is_loyal": false }` | Couldn't count: no caller phone (web chat, email, hidden caller ID), or no hotel answered within 4 s. |
| `{ "found": false, "is_loyal": false, "disabled": true }` | The hotel hasn't switched it on, or its PMS can't list stays by phone. |

With `include_last_stay: true` on a call, a counted answer also has `last_stay`:

```json
{
  "found": true,
  "is_loyal": true,
  "first_name": "Sarah",
  "stay_count": 4,
  "threshold": 3,
  "last_stay": { "room_type": "Corner King" }
}
```

or `"last_stay": null`. The answer never carries a last name, email, address, date, room, hotel, reservation id or the phone number.

## The VAPI tool

One `apiRequest` tool per environment (DEV: `https://daisy-voice-svc.dev.dextr.ai/daisy/guest/loyalty`), attached to each hotel's agent. The caller number and hotel are static parameters; the agent only decides `include_last_stay`.

```json
{
  "type": "apiRequest",
  "name": "checkLoyalGuest_gather_prod",
  "description": "checkLoyalGuest: tells you whether this caller is one of our loyal guests (has stayed with us at least the threshold number of times) and the first name to greet them by. With include_last_stay true (calls only) it also gives the room type of their most recent past stay at this hotel. Call it once at the start of the conversation without include_last_stay, and again with include_last_stay true only when the guest asks for the same room as last time.",
  "url": "https://daisy-voice-svc.dextr.ai/daisy/guest/loyalty",
  "method": "POST",
  "timeoutSeconds": 10,
  "messages": [],
  "headers": {
    "type": "object",
    "properties": {
      "x-api-key": { "type": "string", "value": "<the Daisy prod key the other _prod tools send>" },
      "Content-Type": { "type": "string", "value": "application/json" }
    }
  },
  "body": {
    "type": "object",
    "properties": {
      "include_last_stay": {
        "type": "boolean",
        "description": "true only when the guest asks for the same room as last time"
      }
    }
  },
  "parameters": [
    { "key": "assistant_phone_number", "value": "{{phoneNumber.number}}" },
    { "key": "caller_phone_number", "value": "{{customer.number}}" },
    { "key": "session_type", "value": "CALL" }
  ]
}
```

The text agent calls the same route with `session_type: "SMS"` and the texter's number as `caller_phone_number`, the way its other Daisy tools are called.

## The prompt rule

> **Loyal guests.** At the start of the conversation, call `checkLoyalGuest_gather_prod` once, without mentioning it. If it answers `is_loyal: true`, welcome the guest back warmly, by `first_name` when it is given ("Welcome back, Sarah! It's so nice to hear from you again."). Never say how many times they have stayed or what you looked up. If they say they aren't that person, apologize briefly and carry on as with any guest. Anything else (`is_loyal: false`, `found: false`, `disabled`, no answer): say nothing about it.
>
> **Same room as last time.** If a guest asks for the room they had before, call `checkLoyalGuest_gather_prod` with `include_last_stay: true`. If `last_stay` is given with a `room_type`, offer it in one sentence ("Last time you had our Corner King. Would you like the same room type?"), then check availability for that room type as usual. Never say when they stayed or which room number they had. A specific room can't be promised: offer to note the request for the front desk. If `last_stay` is `null`, missing or has no `room_type`, say you can't see their previous room and ask which room type they'd like. Never guess a room, and never give the last stay to anyone who says they aren't the guest.

## Limits

- **Exact phone matching.** A stay counts only if Cloudbeds holds the caller's number in one of the searched forms (`+1XXXXXXXXXX`, `XXXXXXXXXX`, `XXX-XXX-XXXX`, `1XXXXXXXXXX`). Rarer forms such as `(910) 891-8338`, `+1 (910) 891-8338` (under 2% at Gather) or a number with an extension aren't matched, nor a number stored only as cell phone. A guest who calls from a different phone than they booked with is counted from that phone's bookings only.
- **OTA guests.** Booking.com, Expedia, Airbnb and Hopper bookings often have no phone, or a relay number, so those stays don't count.
- **Caller ID can be faked.** The answer reveals only a first name, a yes/no, and (when asked, on a call) the room type of the last stay at this hotel to a caller using that number; never a date, room, hotel, booking id or contact detail.
- **First page only.** Each search reads at most 100 reservations. A number with more is loyal anyway.
- **Status filter.** The guest list leaves `status` out unless asked, so Daisy relies on Cloudbeds' `status` filter. Check it on DEV (below).
- **Cloudbeds load.** A Gather call with the feature on makes 4 guest-list requests per hotel, 20 in all, at the start of the call (none for a cached number), plus one `getReservations` per guest profile found (usually 0 for a new caller, 1 or 2 for a returning one), all through the 3-per-key limit. Reads for the last stay happen only for stays listed without dates. Watch for `429`s on DEV and in the first days live; a rate-limited hotel is left out of the count, which is then kept 2 minutes only.
- **Profiles.** At most 5 guest profiles per hotel are listed; a number with more is marked incomplete (cached 2 minutes).
- **Not prefetched.** The lookup runs when the agent calls the tool (normally its first turn), not when the session starts; the 4 s limit per hotel bounds the wait.

## Testing

- Unit: `src/services/guestLoyalty/__tests__/loyalGuestService.test.ts` (several hotels, threshold, merge, first name, failures and timeouts, cache, last stay, shared phone, no PII in answers or logs), `src/cloudbeds/services/__tests__/stayHistory.test.ts`, `src/cloudbeds/client/__tests__/fetchGuestList.test.ts`, `src/utils/__tests__/httpClientRedactParams.test.ts`, `src/validators/__tests__/hotelConfigurationSchema.loyalGuest.test.ts`, `src/controller/__tests__/roomReservationController.loyalGuest.test.ts`, `src/controller/__tests__/hotelController.loyalGuest.test.ts` (the `PUT` merge).
- DEV, on two Cloudbeds DEV hotels (for example the Marlo DEV copy on sandbox 320454 and a second sandbox hotel), with `loyal_guest` on, `min_stays: 2` and each hotel in the other's `sister_hotel_ids`:
  1. Make sandbox bookings with a test phone at both hotels. Check some in and out, cancel one. A fake session for that number gets `stay_count` = the checked-out (and checked-in) ones at both hotels; cancelled ones don't count.
  2. Store the number as `+1…`, as 10 digits and as `XXX-XXX-XXXX` on different bookings. All are counted, each once. A number stored only as cell phone is not (documented limit).
  3. **Multi-reservation profile:** make 2 more bookings for an existing guest profile (pick the same guest in Cloudbeds), check them out, and confirm `stay_count` counts all 3 and the log shows one `Cloudbeds getReservationsByGuestId` for that profile.
  4. `include_last_stay: true` on a `CALL` session gives `{ "room_type": … }` of the latest checked-out stay **at that hotel** (by check-out date; edit an older booking afterwards and check it still isn't picked); a booking in the future isn't given; the same request on an `SMS` session has no `last_stay`.
  5. Put a different first name, or no first name, on one booking: `first_name` and `last_stay` are both `null`.
  6. A second request within 10 minutes makes no Cloudbeds call (no `Cloudbeds getGuestList` log line).
  7. Time the route with the 5 Gather DEV hotels as sisters: it should answer well under 4 s, show at most 3 Cloudbeds requests in flight per key, and log no `429`.
