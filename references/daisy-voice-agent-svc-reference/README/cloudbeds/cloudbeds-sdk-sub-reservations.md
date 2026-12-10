# Cloudbeds SDK: multi-room bookings as one reservation (sub-reservations)

This document describes how Dextr books a **multi-room** Cloudbeds SDK booking
as **one Cloudbeds reservation** with one sub-reservation per room, and attaches
the guest's card **once**. Single-room bookings are unchanged.

Related docs:
- [cloudbeds-sdk-payment-flow.md](./cloudbeds-sdk-payment-flow.md): the overall Cloudbeds SDK card flow.
- [Cloudbeds Reservation FAQs](https://developers.cloudbeds.com/docs/reservation-faqs): multi-room reservations, `subReservationID`.
- [postReservation](https://developers.cloudbeds.com/reference/post_postreservation-2), [getRooms](https://developers.cloudbeds.com/reference/get_getrooms-2), [postCreditCard](https://developers.cloudbeds.com/reference/post_postcreditcard-2), [getReservation](https://developers.cloudbeds.com/reference/get_getreservation-2).

---

## 1. Why

The previous flow (`processCloudbedsPaymentAndCreateReservations`) created **one
Cloudbeds reservation per room** and attached the card to each one:

- Room 1: `postCreditCard` with the Payment Element token (`cbpm_…`) worked.
- Rooms 2+: `postCreditCard` with the stored card id Cloudbeds returned for room 1
  (`10000000-…`) failed every time with "An unexpected error occurred", even 15–25
  seconds later.

Those rooms stayed booked and confirmed **without a card**, the guest saw a
successful booking, and only an error log recorded it. Booking every room in one
reservation means the card is attached once and covers all rooms.

---

## 2. Flow

```mermaid
sequenceDiagram
    participant FE as Dextr Frontend
    participant BE as Dextr Backend
    participant CB as Cloudbeds API

    FE->>BE: POST /daisy/cloudbeds/card-token {reservation_review_id, paymentMethodId (cbpm_)}
    BE->>BE: Step 1 - load booking, count pending rooms
    alt 0 or 1 pending room
        BE->>BE: processCloudbedsPaymentAndCreateReservations (unchanged)
    else 2+ pending rooms
        BE->>BE: Step 2 - same checks as old flow + booking claim
        opt a room type has rooms with different guests
            BE->>CB: getRooms(roomTypeID, startDate, endDate)
            CB-->>BE: free physical rooms per type
        end
        BE->>CB: postReservation(one entry per room type with quantity, or per room with roomID)
        CB-->>BE: reservationID + unassigned[] (subReservationIDs)
        opt response lists fewer rooms than sent
            BE->>CB: getReservation(reservationID)
            CB-->>BE: assigned[] + unassigned[]
        end
        opt getReservation fails, a room can't be matched, or saving a room fails
            BE->>CB: putReservation(reservationID, status=canceled)
            BE-->>FE: original error, rooms still pending, guest can retry
        end
        BE->>BE: save each room's subReservationID as external_id, rooms ACTIVE (createCloudbedsSubReservations)
        BE->>CB: Step 3 - postCreditCard(main reservationID, cbpm_), skipped when the booking is charged now
        alt card attached (or not stored: charged now)
            CB-->>BE: cardID, paymentMethodId, redirectUrl (3DS) or null
            opt charge_at_booking hotel, no 3DS pending, something due now
                BE->>CB: Step 4 - chargeReservationBalance(main reservationID, paymentMethodId = cbpm_, up to the rooms' total due now)
                alt charge refused
                    BE->>CB: putReservation(reservationID, status=canceled)
                    BE-->>FE: "Your card could not be charged", rooms pending again
                end
            end
            BE->>BE: Step 5 - confirmations (Telegram note: paid in full / deposit charged / check payment)
            BE-->>FE: {success, cloudbeds_reservation_ids:[reservationID], redirect_url?}
        else card refused
            BE->>CB: putReservation(reservationID, status=canceled)
            BE->>BE: every room back to INACTIVE
            BE-->>FE: error, guest can retry
        end
    end
```

### Decision flow and rollbacks

Every failure after `postReservation` cancels the Cloudbeds reservation exactly
once, so a retry never double-books or finds its rooms taken.

```mermaid
flowchart TD
    A([POST /daisy/cloudbeds/card-token]) --> B[Step 1: load booking<br/>count pending rooms]
    B --> C{Pending rooms?}
    C -- "0 or 1" --> OLD[processCloudbedsPaymentAndCreateReservations<br/>per-room flow, unchanged]
    C -- "2 or more" --> D{Step 2 checks:<br/>SDK hotel, link valid,<br/>same-day cutoff, claim}
    D -- fails --> E1[/Error: nothing booked/]
    D -- ok --> F[2a: validate rooms,<br/>one shared stay?]
    F -- "different dates /<br/>invalid room" --> E1
    F -- ok --> G[2b: same guests per type: one entry with quantity<br/>different guests: getRooms, a free roomID per room]
    G -- "too few free rooms<br/>or getRooms error" --> E1
    G -- ok --> H[2d: postReservation<br/>one call for every room]
    H -- refused --> E1
    H -- "created reservationID" --> I{2e: response lists<br/>every room?}
    I -- no --> J[getReservation reservationID]
    I -- yes --> K[Match subReservationIDs<br/>by roomID, then room type]
    J --> K
    J -- error --> X1[Cancel reservation<br/>rethrow original error]
    K -- "a room unmatched" --> X1
    K -- ok --> L[2g: save each room's<br/>subReservationID as external_id]
    L -- error --> X2[Cancel reservation<br/>rethrow]
    L -- ok --> M[Rooms ACTIVE,<br/>auto-charge step]
    M --> N[Step 3: postCreditCard once<br/>on main reservationID]
    N -- refused --> X3[Cancel reservation<br/>every room back to INACTIVE<br/>KPI payment failed]
    N -- attached --> Q{charge_at_booking<br/>and something due now?}
    Q -- no --> O[Step 5: confirmations]
    Q -- yes --> S[Step 4: one charge on<br/>main reservationID]
    S -- refused --> X4[Cancel reservation<br/>every room back to INACTIVE]
    S -- "charged / unknown / 3DS" --> O
    O --> P([success, cloudbeds_reservation_ids,<br/>redirect_url if 3DS])
    X1 --> R[/Error to guest<br/>rooms still pending, retry allowed/]
    X2 --> R
    X3 --> R
    X4 --> R
    E1 --> R
```

| Failure point | Where | What happens in Cloudbeds | Dextr rooms | Guest sees |
|---|---|---|---|---|
| Checks, dates, free rooms, `postReservation` refused | `processCloudbedsSubReservation`, `createReservationsForBooking` (2a–2d) | Nothing was created | Stay INACTIVE | Error, can retry |
| `getReservation` fallback fails, or a room cannot be matched | `createReservationsForBooking` (2e) | Reservation cancelled (`putReservation status=canceled`) | Stay INACTIVE | Original error, can retry |
| Saving a room's `subReservationID` fails | `createCloudbedsSubReservations` (2g) | Reservation cancelled | Stay INACTIVE | Error, can retry |
| Card refused | `undoCloudbedsSubReservationBooking` (step 3) | Reservation cancelled | Back to INACTIVE | Card error, can retry |
| Charge at booking refused (no money moved) | `chargeCloudbedsSubReservationAtBooking` (step 4) | Reservation cancelled | Back to INACTIVE | "Your card could not be charged", can retry |
| Charge at booking outcome unknown (timeout, 5xx, no balance) | `chargeCloudbedsSubReservationAtBooking` (step 4) | Kept; money may have moved | ACTIVE | Booking confirmed; Telegram note tells the team to check the payment in Cloudbeds |
| A cancel itself fails | any of the above | Reservation may still be live | Unchanged | Original error; a `CRITICAL - could not cancel Cloudbeds reservation …` log is written for follow-up |

The booking claim is always released at the end (`finally`), whichever path is
taken.

### Steps in code

| Step | What happens | Where |
|---|---|---|
| 1 | Load booking review and rooms. Pending rooms are sorted by booking id. 0–1 pending room → old flow, unchanged | `processCloudbedsSubReservation` |
| 2 | Hotel/provider checks, expired-link checks, same-day cutoff, booking claim (same as the old flow) | `processCloudbedsSubReservation` |
| 2a | Validate every room; all rooms must share one stay (a Cloudbeds reservation has one `startDate`/`endDate`) | `CloudbedsReservationService.createReservationsForBooking` |
| 2b | Rooms of one type with the same guests share one entry with `quantity` = number of rooms (no `roomID`, no `getRooms`). Only a type whose rooms have different guests gets one free physical room per Dextr room: `getRooms` with that type and the stay dates, skipping virtual and blocked rooms, and refusing before booking if the type has too few | `createReservationsForBooking`, `pickFreeRoomIds` |
| 2c | Payload: first room's guest/source/notes (`buildPostReservationPayload`), `thirdPartyIdentifier` = parent booking id (`BK123`), the `rooms[i]`/`adults[i]`/`children[i]` entries from 2b | `createReservationsForBooking` |
| 2d | One `postReservation` for all rooms (atomic) | `createReservationsForBooking` |
| 2e | Match each `subReservationID` to its Dextr room (by `roomID`, then room type). If the response lists fewer rooms, read them with `getReservation`. Any failure in this step (rooms still missing, `getReservation` error) → cancel the reservation and rethrow the original error (a failed cancel is only logged) | `createReservationsForBooking` |
| 2f | Pet fees per room on the shared reservation | `createReservationsForBooking` → `linkPetFeeToReservation` |
| 2g | Save each room's `subReservationID` as its `external_id`; special request as one note; rooms ACTIVE and auto-charge step as before (`activateFinalizedReservations`). A failure here cancels the Cloudbeds reservation | `createCloudbedsSubReservations` |
| 3 | `postCreditCard` once, on the main `reservationID`, unless the booking is charged now (step 4 spends the token instead). Refused → `undoCloudbedsSubReservationBooking` (cancel the reservation, rooms back to INACTIVE) | `processCloudbedsSubReservation` → `attachCloudbedsCard` |
| 4 | Charge at booking (`payment_configuration.charge_at_booking`), only when the card needs no 3DS: **one** `chargeReservationBalance` on the main `reservationID` (sub ids can't be charged). Amount = sum of every room's `amount_charged` (what the review page showed as due now), plus 5 cents rounding room for a full payment, capped by the main reservation's balance (which covers every room). Charged once with `paymentMethodId` = the `cbpm1_` token, which Cloudbeds accepts once, so step 3 skipped storing the card; nothing due → the unused token stores the card with `postCreditCard`. Refused → cancel the reservation, rooms back to INACTIVE; unknown outcome → keep the booking and flag it; charge needs 3DS → return its `redirect_url` | `chargeCloudbedsSubReservationAtBooking` → `chargeCloudbedsRoomBalance` |
| 5 | Card-capture confirmations, with the same Telegram payment note as the single-room flow ("Paid in full at booking…" only when the whole stay was charged, "Deposit charged at booking…" for a deposit, "Check the payment in Cloudbeds…" for an unknown outcome); response shape unchanged, so the frontend needs no change | `processCloudbedsSubReservation` |

Step 2 is Cloudbeds-only code (`createCloudbedsSubReservations`), kept out of
`finalizePmsReservations`, which every PMS and payment flow (Stripe, Shift4,
Mews, …) shares. The only change to `finalizePmsReservations` is that its last
part (rooms ACTIVE, auto-charge setup) moved into the private helper
`activateFinalizedReservations`, unchanged, so both can call it.

### Files

| File | Change |
|---|---|
| `controller/roomReservationController.ts` | `submitCloudbedsCardToken` calls `processCloudbedsSubReservation` |
| `services/roomReservation/roomReservationService.ts` | New `processCloudbedsSubReservation`, `createCloudbedsSubReservations`, `undoCloudbedsSubReservationBooking`, `chargeCloudbedsSubReservationAtBooking`; the end of `finalizePmsReservations` moved into `activateFinalizedReservations` (no behaviour change) |
| `cloudbeds/services/reservationService.ts` | New `createReservationsForBooking`, `pickFreeRoomIds`; payload building moved from `createReservation` into `buildPostReservationPayload` (no behaviour change) |
| `cloudbeds/types/*.ts` | Optional `roomID` on room/guest entries, `getRooms` query fields, `isVirtual` on rooms |
| `cloudbeds/services/__tests__/createReservationsForBooking.test.ts` | Unit tests for the payload, matching and failure cases |
| `services/roomReservation/__tests__/cloudbedsCardSubmissionFlow.test.ts` | Flow tests: one reservation and one card attach for 2+ rooms, rollback on a refused card or failed save, single room still on the per-room flow |
| `cloudbeds/services/cloudbedsWebhookService.ts` | New `handleAccommodationRemoved` for `reservation/accommodation_removed`; new `handleDatesChanged` / `handleAccommodationTypeChanged` → `syncCloudbedsRoomChange` → `reconcileCloudbedsRooms` (see "Webhooks" below) |
| `cloudbeds/services/CloudbedsReservationSyncService.ts` | New `syncRoomChange`: one room's changed fields + REVIEW_PENDING (not for rooms with no Dextr payment) in one transaction |
| `cloudbeds/types/WebhookPayload.ts` | New `CloudbedsAccommodationRemovedPayload`, `CloudbedsDatesChangedPayload`, `CloudbedsAccommodationTypeChangedPayload` |
| `cloudbeds/services/__tests__/cloudbedsWebhookService.accommodationRemoved.test.ts` | Webhook tests: cancels only the removed room, skip cases |
| `cloudbeds/services/__tests__/cloudbedsWebhookService.roomChange.test.ts` | Webhook tests for dates/type changes: per-room lookup, skip cases |
| `cloudbeds/services/__tests__/CloudbedsReservationSyncService.syncRoomChange.test.ts` | Row write, REVIEW_PENDING vs NOT_APPLICABLE / EXTERNALLY_MANAGED, no-op, rollback |

### Webhooks

**`reservation/accommodation_removed`**: one room was removed from the reservation in Cloudbeds.

```json
{ "event": "reservation/accommodation_removed", "reservationId": "3305226534193",
  "subReservationId": "3305226534193-3", "propertyId": 320454, "propertyId_str": "320454",
  "roomTypeId": 683055, "roomId": null, "bookingRoomId": "245139951" }
```

`CloudbedsWebhookService.handleAccommodationRemoved`:

1. Finds the hotel by `propertyId_str` (falls back to `propertyId`).
2. Finds the room's row by `external_id = subReservationId`. Each room stores its own sub id, so this finds exactly one row.
3. Skips if: no row, not booked through Dextr, already CANCELLED/NO_SHOW, or not ACTIVE.
4. Calls `cancelReservation(booking_id, CancellationSource.PMS, …, 'Room removed in Cloudbeds')`. `booking_id` is per room (`BK…_3`), so only that row becomes CANCELLED and the other rooms stay ACTIVE. `PMS` source means Dextr doesn't call Cloudbeds back. The usual cancel side effects still run: KPI, guest cancel SMS, payment status REVIEW_PENDING if paid, auto-charge disabled.

Logs: `CloudbedsWebhookService: Processing reservation/accommodation_removed` → `Room cancelled in Dextr` (or the skip reason).

The event must be subscribed for the Cloudbeds app. If no `Received webhook event` log appears for it, it isn't.

**`reservation/dates_changed`** and **`reservation/accommodation_type_changed`**: staff changed a room's stay dates or room type in Cloudbeds.

`dates_changed` carries each room's own dates and sub id (rooms can now have different dates):
```json
{ "event": "reservation/dates_changed", "reservationId": "9891394002555", "propertyId_str": "320454",
  "subReservations": [
    { "id": "9891394002555",   "subReservationId": "9891394002555",   "startDate": "2026-11-12", "endDate": "2026-11-15" },
    { "id": "9891394002555-2", "subReservationId": "9891394002555-2", "startDate": "2026-11-12", "endDate": "2026-11-17" } ] }
```
`accommodation_type_changed` carries one `subReservationId` and `roomTypeId`. If several types change at once, Cloudbeds names only one of them, so every room is read from the full reservation.

Both go to `CloudbedsWebhookService.syncCloudbedsRoomChange`:

1. Finds the hotel by `propertyId_str`.
2. **Pre-check, no API call:** looks up the payload's sub ids (or the main id) with `findLocalReservation`. If none is an ACTIVE Dextr booking, it skips.
3. `reconcileCloudbedsRooms` calls `getReservation` once with the main id. Then, for every Cloudbeds room (`assigned ∪ unassigned`, by `subReservationID`):
   1. Finds the room's row by `external_id = subReservationID`. Skips the room if there is no row, it isn't a Dextr booking, or it isn't ACTIVE.
   2. `buildRoomPatch` collects only the fields that differ: `check_in`/`check_out`, `room_id`/`room_type` (Cloudbeds room type), `num_adults`/`num_children`.
   3. `CloudbedsReservationSyncService.syncRoomChange` writes the changed fields and sets `payment_status = REVIEW_PENDING`, in one transaction, so staff check the price and payment. Rooms with no Dextr payment (`hasNoDextrPayment`: `EXTERNALLY_MANAGED` for `cloudbeds_sdk` bookings, where Cloudbeds charges the guest, or `NOT_APPLICABLE`) keep their status. Nothing is written if no field changed.

Never changed by these events: the price/quote and auto-charge (to be handled later), `status` (cancellations stay with `status_changed`), `previous_status`, `external_id`, the customer, `phone_number`.

Logs: `Processing reservation/dates_changed` → one `Room updated via …` per changed room (changes, `markedForReview`) → `… processed` (`rooms`, `updatedCount`). Skips log `No ACTIVE Dextr room for …`.

The old `handleReservationModified` / `syncUpdateReservation` stays in the code, unused.

---

## 3. Cloudbeds behaviour this relies on

Found from the docs and from dev tests on property 320454 (Prospector Inn):

| Behaviour | Evidence |
|---|---|
| Several `rooms[]` entries with the **same** `roomTypeID` are merged into one room | Dev test BK37547: 3 entries of one type → 1 room created |
| `adults[i].quantity` / `children[i].quantity` are **per room**, not a total for the type | Dev test BK76799: `quantity: 3` for 3 rooms → "allows maximum 2 adults, but 3 were requested" |
| `rooms[i].roomID` books that specific room and forces `quantity` to 1, so same-type rooms stay separate with their own guests | postReservation reference; dev test BK76799 (3 rooms created) |
| One entry with `quantity` N books N unassigned rooms of that type, each with the entry's `adults`/`children` | postReservation reference ("Quantity of rooms for the room type ID") |
| `roomID` only works when **room assignment is enabled in the property's MyBookings settings**; otherwise the room is booked unassigned | postReservation reference |
| `getRooms` with `startDate`/`endDate` returns only rooms unassigned for that stay | getRooms reference |
| `subReservationID`s are not numbered in order (e.g. `…`, `…-2`, `…-3`, no `…-1`) | Reservation FAQ; dev test BK76799 |
| `getReservation` only accepts the main `reservationID` | Reservation FAQ |
| The card on the main reservation is listed under the reservation's `cardsOnFile` | getReservation reference |

**MyBookings room assignment** is needed only for a room type whose rooms have
different guest counts in one booking (for example one Deluxe Queen for 2 adults
and one for 1 adult): only then are rooms sent with `roomID`. Rooms of one type
with the same guests go in one entry with `quantity`, and different room types
each get their own entry, so neither depends on the setting. If the setting is
off for a mixed-guest booking, Cloudbeds may merge the rooms; the flow then logs
`Cloudbeds created N of M rooms`, cancels the reservation and returns an error.

**Confirmation email:** `postReservation` is sent with
`sendEmailConfirmation: true`, the same as the single-room flow, so Cloudbeds
emails the guest as soon as the reservation exists. If a later step cancels it
(rooms merged, card or charge refused), the guest may already have that email.
Single-room bookings behave the same way when the card or charge is refused.

---

## 4. Data stored in Dextr

| Field | Single room / old flow | Multi-room (this flow) |
|---|---|---|
| `reservations.external_id` | Cloudbeds `reservationID` | That room's `subReservationID`: room 1 = `reservationID`, others `reservationID-N` |
| Main `reservationID` | = `external_id` | Only on room 1's row (`external_id`). Not stored on rooms 2+ |
| `payment_status` | `EXTERNALLY_MANAGED` (`NOT_APPLICABLE` if created before that) | `EXTERNALLY_MANAGED` (`NOT_APPLICABLE` if created before that) |

`external_id` has a unique index on `(hotel_id, pms_provider, external_id)`
(migration 143), so rooms cannot share the main `reservationID`.

---

## 5. Tracing in the logs

Every step logs with the prefix `processCloudbedsSubReservation`, followed by the
function it is in:

| Log prefix | What it shows |
|---|---|
| `processCloudbedsSubReservation: step 1 …` | Pending room count and which flow was picked |
| `….createCloudbedsSubReservations.createReservationsForBooking.pickFreeRoomIds` | Free physical rooms for the stay, only for room types whose rooms have different guests |
| `….createCloudbedsSubReservations.createReservationsForBooking: posting one reservation for all rooms` | The `rooms`/`adults`/`children` payload |
| `….createCloudbedsSubReservations.createReservationsForBooking: reservation created` | `cloudbeds_grand_total` vs `dextr_total`; per room: `sub_reservation_id`, `room_id_sent`, adults/children sent vs recorded |
| `….createCloudbedsSubReservations.createReservationsForBooking.getReservation` | Fallback read when the response listed fewer rooms |
| `….createCloudbedsSubReservations: every room saved with its Cloudbeds subReservationID` | Room → sub id mapping saved |
| `processCloudbedsSubReservation.attachCloudbedsCard: step 3 …` | Card attached (`cardId`, 3DS needed) or refused |
| `processCloudbedsSubReservation.undoCloudbedsSubReservationBooking` | Rollback after a refused card |
| `processCloudbedsSubReservation.chargeCloudbedsSubReservationAtBooking: step 4 …` | Charge at booking: amount (`advance`, `total`, `isFullPayment`), charged / nothing due / 3DS / refused / `CRITICAL` unknown outcome |
| `processCloudbedsSubReservation.chargeCloudbedsSubReservationAtBooking.undoCloudbedsSubReservationBooking` | Rollback after a refused charge |
| `processCloudbedsSubReservation.sendZeroDepositCardCaptureConfirmationNotifications` | Confirmations |

CloudWatch Logs Insights:

```
fields @timestamp, @message
| filter @message like /processCloudbedsSubReservation/
| sort @timestamp asc
```

---

## 6. Dev test results

| Case | Result |
|---|---|
| 3 rooms, same type, same guests (BK76799) | ✅ One reservation `3305226534193`, sub ids `…`, `…-2`, `…-3`; card attached once; totals 1438.92 (Cloudbeds) vs 1438.86 (Dextr) |
| Different room types | ✅ |
| Same type, different guest counts | ✅ |
| 1 room (old flow) | ✅ |
| Dextr dashboard shows every room | ✅ |
| Declined card | ⏳ Not tested yet |
| 3DS card | ⏳ Not tested yet |
| Charging the card from Cloudbeds (deposit, balance) | ⏳ Not tested yet |
| Charge at booking, 2+ rooms (one charge on the main reservation) | ⏳ Not tested yet |

---

## 7. Known limits and follow-ups

Not handled yet for multi-room (sub-reservation) bookings:

| Area | Today | Needed |
|---|---|---|
| Cancel from Dextr (dashboard) | Cancelling room 1 sends the main id → Cloudbeds cancels **all** rooms; rooms 2+ send `…-N`, which Cloudbeds most likely rejects | Store the main `reservationID` on every room; cancel the whole booking once; per-room cancel depends on whether Cloudbeds supports removing one room |
| Cancel in Cloudbeds (front desk) | `reservation/status_changed` finds only room 1's row; rooms 2+ stay ACTIVE | Update every room of the reservation. (Removing **one** room is handled: `reservation/accommodation_removed`, see "Webhooks") |
| Modify from Dextr | `putReservation` sends the row's `external_id` with one room and no `subReservationID` | Send the main id with `subReservationID` and the other rooms unchanged |
| Lookups (`getReservation`, door codes, room name/number) | Sub ids are not accepted by `getReservation`; mappers use `assigned[0]` | Use the main id and pick the room by `subReservationID` |
| Room assignment off in MyBookings | Only for same-type rooms with different guests (sent with `roomID`): Cloudbeds merges them; the booking is cancelled and fails, after Cloudbeds may already have emailed the guest (`sendEmailConfirmation: true`, as for single rooms) | Turn the setting on if guests often book same-type rooms with different guest counts |
| Guest-count change in Cloudbeds | No webhook of its own; synced only when a `dates_changed` or `accommodation_type_changed` arrives | Re-read the reservation on another event, or poll |
| Price after a Cloudbeds dates/type change | Quote and auto-charge keep the booking-time amount; the room is only marked `REVIEW_PENDING` (not rooms with no Dextr payment) | Sync the price from Cloudbeds (watch pet fees in `additionalItems` and per-room taxes) |
| Room → sub-reservation matching | Falls back to room type when Cloudbeds does not return `roomID`; same-type rooms with different guests could be linked to the wrong Dextr row | Also match on adults/children |
| Rooms with different dates in one booking | Refused (one reservation has one stay) | Decide: keep refusing or fall back |
| Bookings made with the old per-room flow | Rooms 2+ have no card | Front desk to check and charge manually |
