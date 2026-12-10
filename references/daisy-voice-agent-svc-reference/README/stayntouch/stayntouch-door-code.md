# StayNTouch door codes

`POST /daisy/reservation/door-code` returns a guest's door PIN. For StayNTouch hotels the PIN is read straight from StayNTouch; RemoteLock is not involved. (RemoteLock hotels are covered in the main `README.md`.)

---

## 1. Request

```json
{
  "booking_id": "10412039",
  "session_type": "CALL",
  "assistant_phone_number": "<hotel assistant number>",
  "caller_phone_number": "+15555550123"
}
```

- `session_type` is required (`CALL`, `SMS`, `WEB` or `EXTERNAL`); a request without it fails with `Missing session_type`. Don't use `CHAT` — the middleware skips the hotel lookup for it.
- `caller_phone_number` can instead be sent as an `X-Phone-Number` header.
- No `x-api-key` is needed. The hotel is resolved from `assistant_phone_number` (or `business_id`) by `validatePhoneNumber`.
- `booking_id` is the guest's PMS confirmation number or Daisy's own `BK...` id (upper-cased when it starts with `BK`).
- Only `booking_id` is supported. A request with `guest_name` and `check_out_date` but no `booking_id` is rejected with `getDoorCode: booking_id is required — ask the guest for their booking ID`.
- The branch is chosen by `hotel.pms_provider === STAYNTOUCH`.

## 2. Flow

1. `RoomReservationController.getDoorCode` loads the hotel and routes to `respondWithStayntouchDoorCodes`.
2. `getReservationDetails` finds the reservation(s) for `booking_id` (lookup source `DOOR_CODE`). Only reservations with status `ACTIVE` continue.
3. `StayntouchReservationService.resolveDoorCodes` takes each active reservation and tries `external_id`, then `external_public_id` if the first has no usable code.
4. `resolveDoorCode` calls `GET /reservations/{id}/external_references?hotel_id=<hotel.business_id>` (`StayntouchClient.getReservationExternalReferences`) and reads the `ROOM_PIN` entries. It prefers the one marked `primary`, otherwise the first.
5. The PIN is accepted only if it is all digits after trimming.

No payment check is applied.

## 3. Response

```json
{
  "door_codes": [
    { "booking_id": "BK123", "pin": "4821", "door_code_spoken": "four eight two one" }
  ]
}
```

`door_code_spoken` comes from `digitsToSpoken(pin)`; the exact wording is that function's output.

If no reservation yields a usable PIN, the response is `Door code not found for this reservation` (`NoDataError`).

The service never throws on a StayNTouch failure. A failed `external_references` call is logged as a warning and treated the same as a missing PIN, so the guest sees "not found".

## 4. KPIs

| Stat | Constant | Emitted when |
|---|---|---|
| `stayntouch.door_code.resolved` | `KpiStat.StayntouchDoorCodeResolved` | At least one PIN returned |
| `stayntouch.door_code.not_found` | `KpiStat.StayntouchDoorCodeNotFound` | No PIN found |

Both use `contextName: 'RoomReservationController.getDoorCode'` and `clientId` = the assistant phone number.

## 5. Code map

| Piece | Location |
|---|---|
| Route | `src/router/roomReservationRouter.ts` (`/reservation/door-code`) |
| Controller branch | `RoomReservationController.respondWithStayntouchDoorCodes` |
| Service | `StayntouchReservationService.resolveDoorCode` / `resolveDoorCodes` |
| Client | `StayntouchClient.getReservationExternalReferences` |
| Response type | `src/stayntouch/types/ExternalReferencesResponse.ts` |
| Tests | `StayntouchClient.getReservationExternalReferences.test.ts`, `reservationService.resolveDoorCode.test.ts`, `roomReservationController.getDoorCode.test.ts` |

The controller takes a `stayntouchServiceFactory` (hotel id → service) because the StayNTouch service is built per hotel. Tests inject a fake that only implements `resolveDoorCodes`.

## 6. Testing locally

1. From `websocket-server/`, run `npm run dev` (port from `PORT` in `.env`).
2. `POST http://localhost:<PORT>/daisy/reservation/door-code` with the body above, including `session_type`.
3. The hotel must have `pms_provider = STAYNTOUCH` and valid StayNTouch credentials in `external_auth_config`.
