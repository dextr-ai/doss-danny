# StayNTouch — Payment handling on `edit_reservation` (stay extension): implementation plan

Status: **implemented for StayNTouch hotels on Shift4** (see §5 for where the code differs from this plan). Decisions in §4 are settled: StayNTouch is the source of truth. Related docs: `stayntouch-edit-reservation-payment.md`, `stayntouch-room-pricing.md`.

Entry point: `handleEditReservation` in `websocket-server/src/services/stayntouch/stayntouchWebhookService.ts`. It fetches the full reservation with `client.getReservation` and passes it to `syncEditReservation`, which today patches only the `reservations` row and the customer. It never touches `quotes` or payments.

---

## 1. What `getReservation` gives us

Sample (trimmed): arrival `2026-12-23`, departure `2026-12-29`, `deposit_amount: 48.0`, 7 `stay_dates` entries (12-23 … 12-29), each `amount: "84.00"`, `exclusive_tax_amount: "0.00"`, `inclusive_tax_amount: "7.64"`, one Shift4 `PAYMENT` transaction of 48.00 in `bills[].transactions[]`.

- `normalizeGetReservationStayDates` (`stayntouch/utils/stayDates.ts`) strips the checkout-date entry, so the usable `stay_dates` are **6 nights** (12-23 … 12-28).
- New room total = `Σ (amount + exclusive_tax_amount)` over the normalized nights. `amount` already includes inclusive tax. Sample: 6 × 84.00 = **504.00**.
- `deposit_amount` = payments StayNTouch has recorded (**48.00**, equal to the single Shift4 transaction).
- Balance in the sample: 504.00 − 48.00 = **456.00**.

## 2. Risks to resolve before coding

1. **Addons / pet fee.** Assumption (decided): `stay_dates[].amount` already includes the pet fee and addons, so the PMS total is used as is. Worth confirming once on a booking with a pet, because Dextr computes the pet fee itself (`applyPetFeeToStayntouchQuote`) and the quote's `fees` split depends on it.
2. **`deposit_amount` is PMS-side only.** It is the paid figure used for the balance (PMS is the source of truth). A Dextr refund or autocharge may not be reflected there yet, so Dextr's `Σ payments − refunds` is compared with it and a mismatch raises an alert.
3. **PMS-originated bookings have no `quotes` row.** `StayntouchReservationSyncService` contains no quote handling. Dextr-created bookings already have one.
4. **Echo loops.** A Dextr-initiated modification updates StayNTouch, which fires `edit_reservation` back. This must not charge twice. Webhook retries carry the same risk.
5. **Wrong hotel resolved.** Two hotels share `business_id = 547` (Meadowmere Resort and Harraseeket Inn), so `getHotelByBusinessId` can pick the wrong one and the handler logs "No local reservation". Fix the data first (see the duplicate business_id issue), or this feature will be skipped for affected hotels.
6. **`server.ts` has `initializePaymentEventHandlers()` commented out** in the working tree. Shift4 refunds depend on it; do not ship with it disabled.

## 3. Plan

1. **Detect an extension.** Before `syncEditReservation` overwrites the row, compare `localReservation.check_in/check_out` with the fetched `arrival_date/departure_date`. If the nights did not change (or the room total did not change), skip all payment work.
2. **Build PMS figures** from the response: `roomTotal` (§1), `pmsPaid = deposit_amount`.
3. **Update the quote** in the same transaction as the reservation sync:
   - Total = `Σ (amount + exclusive_tax_amount)` over the normalized nights (assumed to include the pet fee).
   - `taxes = Σ (tax_amount + exclusive_tax_amount)`; keep `fees` from the old quote; `base_rate = total − taxes − fees`, so `base_rate + taxes + fees` equals the PMS total exactly.
   - Leave `amount_charged` unchanged (matches existing modify behaviour).
   - Store the fresh nights in `quote_object.pricing.stay_dates`.
   - If no quote row exists, insert one.
   - Use `quoteService.updateQuote` / `createQuote`.
4. **Compute the balance** after commit: new total (PMS) − `deposit_amount` (PMS paid). Also compute Dextr's `Σ payments − Σ refunds` via `_getReservationPaymentInfo`; if it differs from `deposit_amount`, log both and send a Telegram alert for staff to review. The PMS figure still drives the balance.
5. **Act on the balance** by reusing `_handleReservationModificationPaymentShift4` (and the Stripe equivalent) through a new public wrapper on `RoomReservationService`, selected by `hotel.payment_provider`. Pass the **original** dates so the full-vs-partial deposit model is decided from the original nights:
   - Owes, partial/zero-deposit hotel → replace the autocharge with the new balance.
   - Owes, full-payment hotel → `chargeReservationImmediately` with `reason: 'reservation modification'`.
   - Overpaid (shortened stay) → Telegram alert for a manual refund (no automatic refund).
   - Exactly paid → disable any pending autocharge.
6. **Idempotency.** Skip the payment step when the stored quote total already equals the recomputed total (covers echoes and retries). Do the payment step after the DB transaction commits.
7. **Housekeeping.** `logKpi` with `KpiStat.PmsBookingModified` (instrument only the outcome); set `payment_status`; skip cancelled and no-show reservations; update `README.md` (payment flows).
8. **Tests** with `createExternalServiceStubs` and `createTestRoomReservationService`:
   - extension, partial-deposit hotel (new autocharge for the balance)
   - extension, full-payment hotel (immediate charge)
   - echo / retry (no second charge)
   - edit with no price change (no quote or payment work)
   - PMS-originated booking with no quote row
   - shortened stay (refund alert, no charge)
   - Dextr vs PMS paid mismatch (alert, balance still uses `deposit_amount`)

## 4. Decisions (settled)

| # | Question | Decision |
|---|---|---|
| 1 | "Paid so far" | `deposit_amount` (PMS source of truth); alert Telegram when it differs from Dextr's payments minus refunds |
| 2 | Scope | Extensions get a balance charge; shortened stays send a refund alert only |
| 3 | Pet fee / addons in `stay_dates[].amount` | Assumed included; use the PMS total as is |
| 4 | Which hotels/providers first | Still open. Suggested: StayNTouch hotels on Shift4 first |

## 5. As implemented

- `StayntouchReservationSyncService.syncQuoteFromPms` (inside the `syncEditReservation` transaction) rewrites `quotes.base_rate`, `taxes` and `quote_object.{base_rate,taxes,total_amount}`; it returns a `priceChange` only when the total changed. This is the idempotency check, so it also covers shortened stays.
- `StayntouchWebhookService.handleEditReservation` calls `RoomReservationService.reconcileStayntouchEditPayment` after the sync commits, only when `priceChange` is set and `hotel.payment_provider` is Shift4. Reconcile errors are logged and the webhook still returns success, because the sync is already committed.
- `reconcileStayntouchEditPayment` reuses the balance logic extracted from `_handleReservationModificationPaymentShift4` into `_applyModificationBalanceAction`.
- Differences from the plan above:
  - `taxes` is the sum of **exclusive** tax only, matching how Dextr stores quotes (inclusive tax stays inside `base_rate`). `base_rate = total − taxes − fees`.
  - A reservation with no quote row is skipped with a warning instead of getting a new row (only Dextr-originated bookings reach this code, and they already have a quote).
  - `quote_object.pricing.stay_dates` is **not** rewritten; a later Dextr-initiated modification re-prices retained nights from the stale copy.
  - Multi-room bookings are skipped with a warning.
  - `QuoteRepository.update` / `QuoteService.updateQuote` gained an optional transaction argument.
