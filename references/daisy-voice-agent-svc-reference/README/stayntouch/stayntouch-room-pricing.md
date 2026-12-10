# StayNTouch — Daily Room Price Calculation (flow + storage)

How the nightly room price becomes a quote, a deposit amount and a stored `quotes` row for StayNTouch hotels. Read this before changing `edit_reservation` payment handling (see `stayntouch-edit-reservation-payment.md`).

> Findings are from reading the code on branch `fix/stayntouch-edit-reservation-sync`. Items marked **(inferred)** were not traced end-to-end.

---

## 1. TL;DR

- **StayNTouch is the source of truth for nightly prices.** Dextr never keeps a rate table. Every quote calls `GET /hotels/{id}/availability/room_rates`, which returns one `stay_dates[]` entry per night.
- Dextr only **adds** on top: the pet fee (computed locally from the StayNTouch pet addon), the **deposit policy** (decides how much of the total to charge now) and a rounding pass.
- The result is a `PMSQuote`, stored as one row in `quotes` (per room) with the full API snapshot in `quote_object`.
- **Total of a reservation = `base_rate + taxes + fees`** on the quote row (`getReservationTotalAmount`, `utils/reservation.ts`). `amount_charged` is the amount to collect up front, **not** the total.

---

## 2. Flow: availability → quote → reservation

```
Guest asks for dates / room
  │
  ├─ 1. GET /hotels/{id}/availability            (client.getAvailability)
  │      -> results[] = { rate_id, rate_code, room_types[], deposit_rule_info, cancel_rule_info }
  │
  ├─ 2. GET /hotels/{id}/availability/room_rates (client.getRoomRates, per room type + rate)
  │      -> stay_dates[] = { date, rate_amount, addon_amount, exclusive_tax,
  │                          inclusive_tax, exclusive_tourist_tax, total_amount, ... }
  │         plus totals: total_stay_cost, total_exclusive_tax, ...
  │
  ├─ 3. Round every money field (roundCurrency)
  │
  ├─ 4. Pet fee (only if num_pets > 0 and the hotel has a "pet" addon)
  │
  ├─ 5. Deposit policy -> amountCharged
  │
  └─ 6. PMSQuote returned; persisted when the reservation is created
```

### 2.1 Where each step lives (`stayntouch/services/reservationService.ts`)

| Step | Method | Notes |
|---|---|---|
| Single-room availability + prices for the agent | `getRoomAvailabilityWithQuote` (≈ 681), `…Lite` (≈ 807), `getAllRatesForRoomType` (≈ 1018) | Loops over rate codes allowed for the hotel (`isAllowedRateCode`) and calls `_computeRoomTypePricing` per room type |
| Multi-room | `getMultiRoomAvailabilityWithQuote[Lite]` (≈ 1358 / 1426) | Same math per room |
| Pricing math for one room type + rate | `_computeRoomTypePricing` (≈ 562) | Steps 2–5 above |
| Final quote for one chosen room | `getQuote` (≈ 2180) | Re-runs availability, picks `rate_id` (optionally filtered by the requested rate code), then steps 2–5. Builds `raw_response` |
| Quote for an edit (dates / room change) | `getQuoteForModification` (≈ 2427) | See §5 |

### 2.2 The numbers

For one night (`stay_dates[i]`), StayNTouch returns `rate_amount`, `addon_amount`, `exclusive_tax`, `inclusive_tax`, `exclusive_tourist_tax` and `total_amount`. Dextr then computes:

```
addons    = Σ stay_dates[].addon_amount
base_rate = total_stay_cost − total_exclusive_tax − addons
taxes     = total_exclusive_tax              (Σ stay_dates[].exclusive_tax)
fees      = addons                           (+ pet fee, see below)
total     = total_stay_cost  (= base_rate + taxes + fees)
```

- Everything is rounded with `roundCurrency` at every step (`formatMonetaryValues`).
- `base_rate` is **not** the sum of `rate_amount`; it is derived by subtraction from `total_stay_cost`.
- Inclusive tax is already inside `rate_amount`, so it is not added again.

### 2.3 Pet fee (`applyPetFeeToStayntouchQuote`, `stayntouch/utils/helper.ts`)

The pet fee is computed in Dextr, not by StayNTouch's rate call.
- The addon is found with `fetchPetFeeAddon` (first addon whose name contains "pet").
- Pre-tax fee = `addon.amount × quantity × nightsMultiplier`.
  - `quantity` comes from `addon.amount_type` (per pet or per room).
  - `nightsMultiplier` comes from `addon.post_type`: `STAY` → every night, `NIGHT` / `LAST_NIGHT` → 1, `WEEKLY` → `ceil(nights / 7)`.
- Tax on the fee uses the effective rate of the **first night**: `exclusive_tax / (rate_amount + addon_amount)`.
- It adds to `fees` and `taxes` and sets `amountCharged = total_amount`.
- The deposit policy runs afterwards (§3), so it overrides that `amountCharged`.

### 2.4 Rate IDs and the rate cache
- `rate_id` and `rate_code` come from the availability call. `quote_object` and `reservations.rate_code` keep them.
- `hotel_configurations.hotel_rates` (jsonb, migration `131`) caches `GET /hotels/{id}/rates`. It is filled by `HotelService.syncHotelRatesForStayntouchHotels` (the scheduled job at `scheduledJobsController`, `syncHotelRates`). `getHotelRatesWithCache` reads it and falls back to the API.
- This cache only maps rate codes and ids. **It holds no nightly prices.** The prices are always fetched live.
- Rate codes shown to guests are filtered by `hotel_configurations.rate_code_config` (allowed codes; `full_deposit` list).

---

## 3. Deposit policy (how much to charge now)

`applyInitialDepositPolicyToStayntouchQuote` (`stayntouch/utils/helper.ts` ≈ 57) returns the amount to collect at booking. Order of rules:

1. `payment_provider = NOT_APPLICABLE` → `0`.
2. Rate code is in `rate_code_config.full_deposit` (`requiresFullDeposit`) → full `total_stay_cost`.
3. No `initial_deposit_policy` (or disabled) → `null`; the caller keeps `amountCharged = total`.
4. Otherwise pick the first tier matching the **night count** (`min_nights` / `max_nights`):

| `deposit_type` | Deposit |
|---|---|
| `FIRST_NIGHT_PLUS_TAX` | first night `rate_amount + exclusive_tax` |
| `FIRST_NIGHT_PLUS_TAX_PLUS_FEE` | first night `rate_amount + exclusive_tax + addon_amount` |
| `PERCENTAGE` | `total_stay_cost × value / 100` |
| `FLAT` | `value` |

   The result is capped at `total_stay_cost`.

Meaning of the values (see the README autocharge section): `PERCENTAGE 100` = full upfront, `0` = zero deposit with card capture, anything else = partial deposit and the rest is autocharged later.

Policy config: `hotel_configurations.initial_deposit_policy` (migration `135`).

---

## 4. Database: where prices are stored

### 4.1 `quotes` (migration `006` + `100`)

| Column | Meaning |
|---|---|
| `reservation_id` | one quote per reservation (per room in a multi-room booking) |
| `base_rate`, `taxes`, `fees` | money breakdown (floats). **Sum = reservation total** |
| `amount_charged` | deposit to collect at booking (from the deposit policy), or `0` for a forced zero deposit |
| `quote_object` (json) | the whole `PMSQuote`: `raw_response` (availability + pricing snapshot), `pricing` (with `stay_dates[]`), `room_type_id`, `rate_id`, `rate_code`, `deposit_rule_info`, `cancel_rule_info`, `currency` |
| `platform_pricing` (jsonb, nullable) | extra platform-side breakdown, validated by `validatePlatformPricing` |

`quotes` has no unique constraint on `reservation_id`; `QuoteRepository.findByReservationId` returns the newest row.

Model: `models/Quote.ts`. Repository: `repositories/QuoteRepository.ts`. Service: `services/quote/quoteService.ts`.

### 4.2 `reservations` (related columns)
`check_in`, `check_out`, `room_id` (StayNTouch room type id), `room_type`, `rate_code`, `num_adults`, `num_children`, `num_pets`, `external_id` (StayNTouch reservation id), `external_public_id` (confirmation number), `business_id`.

### 4.3 Payment tables
`payments` and `payment_reservations` hold what was actually charged. They are separate from the quote. See the payment docs.

### 4.4 Who writes and reads the quote

| Action | Code |
|---|---|
| Insert on booking | `RoomReservationService` builds `quotesCreationData` with `amount_charged: isForceZeroDeposit ? 0 : quote.amountCharged` and calls `quoteService.createQuote(s)` (≈ lines 1078, 1448, 2025) |
| Update on a Dextr-initiated edit | `modifyReservation` (≈ 4505) merges the new quote and calls `quoteService.updateQuote` |
| Read for the total | `getReservationTotalAmount(reservation)` = `base_rate + taxes + fees` |
| Read the nightly breakdown | `quote_object.pricing.stay_dates[]` |

---

## 5. Re-pricing on modification (`getQuoteForModification`)

Used by the Dextr-initiated edit path. Steps:
1. Fetch the live reservation from StayNTouch (`client.getReservation`). It reads the old dates, room type, rate id and guest counts from `stay_dates[0]`.
2. Return the stored `quote_object` untouched if the dates and the room type did not change.
3. Split the new date range into:
   - **retained nights**: dates that already exist in the stored `quote_object.pricing.stay_dates` (reused as is, so an unchanged night keeps its old price)
   - **new nights**: fetched with `getRoomRates`, grouped into contiguous ranges (`groupContiguousDates`).
   If the room type changed, nothing is reused; every night is re-fetched.
4. Recompute totals from the merged `stay_dates`, then re-apply the pet fee and the deposit policy.
5. **`amountCharged` is preserved:** if the old quote already had `amount_charged > 0` and the rate code is not a full-deposit code, the new `amountCharged` is the **old** value. The modification flow in `RoomReservationService` then charges or refunds the difference between the new total and what was paid.

Consequence: `base_rate + taxes + fees` carries the new total, while `amount_charged` stays as the original deposit (except on full-deposit rates). An earlier note in `stayntouch-edit-reservation-payment.md` says `amount_charged` becomes the new full total; for StayNTouch that holds only when the rate is full-deposit or no deposit was collected.

---

## 6. What this means for `edit_reservation`

- The webhook sync (`updateReservationFromPms`) changes dates and room fields but **never touches `quotes`**, so `base_rate + taxes + fees` goes stale and every later balance calculation is wrong.
- `StayntouchReservationSyncService` has no quote handling at all (no `quote` reference in the file). A reservation created through `create_reservation` sync therefore gets **no quotes row (inferred)**, and `getReservationTotalAmount` returns `0` for it. This only matters if you extend edit handling past Dextr-originated bookings.
- To re-price a PMS-side edit you can reuse `getQuoteForModification`: it needs the local reservation with its quote, the new dates and the new room type id. It already reuses unchanged nights. The open question (also in the payment doc) is whether to trust the Dextr re-quote or the StayNTouch folio (`bills[].transactions[]`), since staff may override rates in the PMS.
- Staff-edited nightly rates are the one thing `getQuoteForModification` cannot see: retained nights come from the stored quote, new nights from the public room-rate API. Neither reflects a manual override in the folio.
- Guest-count changes: `getQuoteForModification` reads adults and children from the **PMS** `stay_dates[0]`, so a guest-count edit in StayNTouch is picked up on the fetch, but retained nights are not re-priced for it **(inferred)**: only new nights call `getRoomRates` with the new counts. Date-only reuse would keep the old occupancy price.

---

## 7. Key code references

| Area | Location |
|---|---|
| Rate / availability API calls | `stayntouch/client/stayntouchClient.ts` (`getAvailability`, `getRoomRates`, `getHotelRates`) |
| Quote building | `stayntouch/services/reservationService.ts` (`_computeRoomTypePricing`, `getQuote`, `getQuoteForModification`) |
| Deposit, pet fee helpers | `stayntouch/utils/helper.ts` |
| Common quote shape | `pms/types/Quote.ts` (`PMSQuote`) |
| Quote persistence | `services/quote/quoteService.ts`, `repositories/QuoteRepository.ts`, `models/Quote.ts` |
| Reservation total | `utils/reservation.ts` (`getReservationTotalAmount`) |
| Rate cache | `HotelService.syncHotelRatesForStayntouchHotels` / `getCachedHotelRates`, column `hotel_configurations.hotel_rates` |
| Deposit / rate config | `hotel_configurations.initial_deposit_policy`, `rate_code_config` |
