# ResNexus Availability Exchange API: reference

Availability Exchange (AE) is ResNexus's API for partners such as OTAs and revenue managers. Partners use it to read a property's rooms, rates, availability and policies, and to make reservations.

Sources:
- the official docs at https://info.availabilityexchange.com/documentation, checked on 2026-12-10;
- our own calls against four live properties: 2258 The Harrison, 15028 Hotel Pension Anna, 18158 Los Rios Campground and 3134 Ouray Riverside Resort.

---

## 1. Basics

| | |
|---|---|
| Base URL | `https://www.availabilityexchange.com/gateway/<endpoint>` |
| Auth | HTTP Basic: `Authorization: Basic base64(<username>:<passkey>)` |
| Read endpoints | `GET` with query parameters |
| Write endpoints | `POST` with a JSON body (`Content-Type: application/json`) |
| Dates | `YYYY-MM-DD`. Dates in the past return an error. |
| Errors | HTTP 200 can still carry problems in `response_errors` (a list of strings), so always check it. 400 means bad parameters, 401 bad credentials or no access, 500 a server error, 503 maintenance. |
| Sandbox | `business_id` **16609** ("Developer Hotel Sample"). Responses include a "test property only" warning. |

**Our setup (Dextr):**
- Credentials are in `RESNEXUS_USERNAME` / `RESNEXUS_PASSWORD`. They are never committed. Locally they live in `.env`; deployed, they come from the S3 env file.
- Daisy URL-encodes the username and passkey before base64-encoding them (`src/resNexus/utils/resNexusAuth.ts`). Some keys contain special characters and fail without this.
- Our account is an **OTA connection type**. That gives access to the OTA endpoints but **not** to `getreservation` or `setrates`, which return 401.
- A property must connect to us in its ResNexus back office (Availability Exchange settings) before we can see it.

### Connection types

| Type | Gets | Can't use |
|---|---|---|
| **OTA** (us) | All read endpoints + GetQuote, AddReservation, ModifyReservation, CancelReservation | GetReservation, SetRates |
| **Revenue Management** | All read endpoints + GetReservation, SetRates | GetQuote and the reservation endpoints |

### Key concepts

- **Unit**: one bookable thing: a room, cabin, RV site, tent site, Jeep or parking spot.
- **Unit group**: units with the same amenities and the **same rates**, so effectively a room type. When you quote or book a group, ResNexus picks a free unit in it. Properties set up groups per partner. Once a property has groups, individual units may no longer be queryable.
- **Stay dates vs check-in/out**: availability, rates and calendar take **stay dates**, and `end_date` is the **last night**, inclusive. Quote, lowest-rate and the reservation endpoints take `check_in` / `check_out`.
- **Guest types**: 1 = adults, 2 = children, 3–6 = custom types the property names (e.g. "Pets", "Dogs", "Tent", "Car"). Only `getbusinesses` and `setrates` mention types 3–6. Quotes and reservations can't take them.

---

## 2. Endpoint map

| # | Endpoint | Method | Category | Who can call | Daisy uses it? |
|---|---|---|---|---|---|
| 1 | `getbusinesses` | GET | Getting started | All | No |
| 2 | `getpolicies` | GET | Business details | All | No (response model exists) |
| 3 | `getbookinglink` | GET | Business details | All | No |
| 4 | `getunits` | GET | ARI | All | No |
| 5 | `getunitgroups` | GET | ARI | All | **Yes** |
| 6 | `getavailability` | GET | ARI | All | No |
| 7 | `getAllAvailability` | GET | ARI | All | **Yes** (main availability search) |
| 8 | `getrates` | GET | ARI | All | No |
| 9 | `getlowestrate` | GET | ARI | All | No (response model exists) |
| 10 | `getcalendar` | GET | ARI | All | **Yes** (min stay, prices) |
| 11 | `getquote` | GET | OTA only | OTA | **Yes** |
| 12 | `addreservation` | POST | OTA only | OTA | **Yes** |
| 13 | `modifyreservation` | POST | OTA only | OTA | **Yes** |
| 14 | `cancelreservation` | POST | OTA only | OTA | **Yes** |
| 15 | `getreservation` | GET | Revenue Mgmt only (deprecated; retired in 2027) | RM | No (401 for us) |
| 16 | `setrates` | POST | Revenue Mgmt only | RM | No (not available to us) |

ARI = Availability, Rates & Inventory. Daisy's ResNexus calls are in `src/resNexus/service/reservation/reservationService.ts`.

---

## 3. Getting started & business details

### 3.1 `getbusinesses`: list the properties connected to us

**Params:** `business_id` (optional, comma-separated). Leave it out to list every property connected to our account.

**Returns** `businesses[]` with:
- **Identity and location:** `business_id`, `name`, `address` (+ street, city, state, post code, `address_country_id` (236 = US)), `latitude`, `longitude`.
- **Contact:** `phone`, `email`. These are filled only if the property accepted **us** specifically. Properties that "share all" return empty strings.
- **Booking settings:**
  - `website`, `currency`
  - `accepting_reservations`: if false, we can't book through AE and must send guests to `getbookinglink`
  - `months_in_advance`: how far ahead bookings are allowed
  - `industry_flags`: e.g. HOTEL, BED_AND_BREAKFAST, RESORT, RV_AND_CAMPGROUND, VACATION_HOME
- **Guest types:** `children_allowed`, `guest_type_3…6_allowed`, `custom_children_name`, `custom_guest_type_3…6_name`. For example, Los Rios names type 3 "Pets".
- `rate_adjustment`: resellers only, hidden from us.

**Use it for:** checking a property is connected, its currency and type, and whether it takes AE bookings.

### 3.2 `getpolicies`: the property's policies, as free text

**Params:** `business_id` (required).

**Returns** `policies` with seven **free-text** fields (often HTML, `\r\n`, or the property's own formatting):

| Field | What it holds | Notes from real data |
|---|---|---|
| `GeneralPolicies` | General lodging rules | The Harrison puts everything here: cancellation, check-in, no pets, minimum age. |
| `AdditionalPolicies` | The back-office **Settings → Operations → Policies** list | Entries are joined as `TITLE - text` with no separators. Pension Anna, Los Rios and Ouray keep pets, cancellation and deposit rules here. |
| `ArrivalTimes` | Check-in window | e.g. "CHECK IN 4:00 PM - 7:00 PM…". Often null. |
| `InitialDepositPolicies` | Generated from deposit settings | "AUTO-COLLECT At the time of booking, X% …" |
| `ScheduledDepositPolicies` | Generated from deposit settings | e.g. "3 day(s) before arrival, 100% … collected" |
| `ChildrenAndPetPolicies` | Children and pets | Often **empty**. Pet rules usually sit in the general or additional policies instead. |
| `CreditCardSecurity` | Card-handling text | Boilerplate |

**Caveats:**
- **There are no structured fields.** No pet fee, deposit percentage, cancellation window or check-in time comes as data. Everything must be read from the text.
- The policy text and the actual deposit in quotes often disagree:
  - Pension Anna's text says first night + tax for 1–2 nights and 50% for 3+, but `amountCharged` is the full total.
  - Ouray's text says one night including tax, but `amountCharged` is the first night **without** tax.
- Dextr keeps the structured versions in `hotel_configurations`: `initial_deposit_policy`, `pet_fee_configuration` and `pet_policy_configuration`.

### 3.3 `getbookinglink`: link to the property's ResNexus booking engine

**Params:** `business_id`. **Returns** `booking_url`.

**Use it for:** a fallback when `accepting_reservations` is false, or as a comparison. The booking engine shows packages, promo codes and guest-type drop-downs (e.g. pets) that the API doesn't expose.

---

## 4. ARI: units, availability and rates

### 4.1 `getunits`: every individual unit

**Params:** `business_id`, `unit_id` (optional, comma-separated).

**Returns:**
- **Property-level:** `children_allowed`, `age_considered_child` (a child is this age or under), `children_included_in_occupancy`.
- **Per unit:**
  - `unit_id`, `name`, `description`
  - `capacity` (adults + children), `max_children`
  - `fees_per_stay`, `fees_per_day`, `image_urls[]`, `unit_group_id`
  - `unit_type`: ROOM, CABIN, TENT_SITE, RV_SITE, EVENT_SPACE or EQUIPMENT_RENTAL
  - RV fields: `site_length`, `site_amps`, `site_features` (PULL_THROUGH, BACK_IN, SEWER, WATER, …)
  - `default_rate`: **deprecated; always 0**

**Note:** descriptions sometimes include useful details such as "Pet Friendly" in Ouray's names, nearby units, or shade. There is no pets-allowed flag.

### 4.2 `getunitgroups`: room types. Quotes and bookings use these IDs.

**Params:** `business_id`.

**Returns** `unit_groups[]`:
- `unit_group_id`, `name`, `description`
- `unit_ids[]`, `number_of_units`
- `per_unit_capacity`, `max_children`
- `fees_per_stay`, `fees_per_day`, `image_urls[]`
- `unit_type`, plus the RV site fields
- `default_rate`: deprecated

**Daisy uses it for** the room-type catalogue: names, capacity and images. A unit group can be a **non-lodging** item, e.g. Ouray's "Parking-Reserved Overflow Parking", "FIREPIT - Campfire Rental" and Jeep rentals, so filter these out.

### 4.3 `getavailability`: availability per night (no prices)

**Params:**
- `business_id`, `start_date`, `end_date` (inclusive, the last night)
- `unit_id` **or** `unit_group_id` (optional)

**Returns** `availability[]`: one item per unit or group, with `capacity`, `max_children`, `query_start`, `query_end`, and `availability`. That last field is a comma-separated string with one value per night:
- for a **unit**: `1` = free, `0` = taken;
- for a **group**: the number of free units, e.g. `"4,4,3,0,2"`.

### 4.4 `getAllAvailability`: every free group or unit for a stay, **with prices**

**Params:** `business_id`, `start_date`, `end_date` (inclusive, the last night), `num_adults` (**required in practice**; without it the call fails with "Missing NumAdults"), `num_children`.

**Returns:**
- **If the property uses groups**, `groups[]` with:
  - `unit_group_id`, `unit_group_name`, `number_of_units_available`
  - `rate`: total for the stay, before tax
  - `taxes`, `fees`
  - `amountCharged`: estimated deposit taken at booking
  - `rate_for_date_list[]`: `{ResDate, Rate}` per night
- **Otherwise**, `units[]` with `unit_id`, `unit_name`, `unit_is_available` and `rate`.

**Daisy's main availability search.** One call gives every bookable room type and its price for the guest's dates and party size. Groups that aren't free for **every** night are left out.

### 4.5 `getrates`: rate periods for a date range

**Params:** `business_id`, `unit_id` **or** `unit_group_id` (comma-separated allowed), `start_date`, `end_date`, `num_adults`, `num_children` (optional).

**Returns:**
- **Property-level:** `children_allowed`, `age_considered_child`, `children_included_in_occupancy`.
- **Per unit or group, in `rates[]`:** `query_start`, `query_end`, and `Rates[]` periods. Each period has:
  - `rate`, `start`, `end`
  - `number_of_adults`: adults included in the rate
  - `extra_adult_rate`
  - `children_included_in_rate`, `extra_child_rate`

**Use it for:** a price grid, or explaining extra-adult and extra-child charges. Use `getquote` for an exact stay price.

### 4.6 `getlowestrate`: the cheapest itinerary at the property

**Params:** `business_id`, `check_in`, `check_out`, `num_adults` (default 2), `num_children` (default 0).

**Returns** the same shape as a quote: `pricing_type` = `LowestForItinerary`, `available`, `base_rate`, `taxes`, `fees`, `amountCharged`, `unit_group_id`, `booking_link`, `currency`, `occupancy`, and `rate_for_date_list[]`.

**Caveat:** it returns the cheapest **unit group of any kind**. At Ouray it returned **Overflow Parking at $25/night** and at Los Rios a tent site. It isn't "cheapest room" unless the property only sells rooms.

### 4.7 `getcalendar`: price, inventory and min-stay per date range, for every group

**Params:** `business_id`, `start_date`, `end_date` (inclusive), `unit_group_id` (optional, comma-separated).

**Returns:**
- `calendars[]`, one per group: `unit_group_id`, `currency`, `multi_unit` {`total_units`, `unit_ids[]`}.
- `data[]` blocks, each covering a run of dates (`start_date`–`end_date`) that share the same values:
  - `price`: per night
  - `available_units`, `booked_units`, `blocked_units`
  - `adults_included_in_rate`, `extra_adult_rate`
  - `min_stay`: minimum nights for arrivals in that range

**Daisy uses it for** minimum-stay rules and nightly prices. It's the best single call for a price-and-occupancy picture over many dates. We used it to spot likely promotions: dips below a room's usual weekday or weekend price, e.g. Ouray's Christmas-week rates and Pension Anna's last-minute 15% drop. **The API never labels a promotion.**

---

## 5. OTA-only endpoints (our connection type)

### 5.1 `getquote`: exact price for one stay in one unit or group

**Params:** `business_id`, `unit_id` **or** `unit_group_id` (exactly one), `check_in`, `check_out`, `num_adults` (default 2), `num_children` (default 0).

**Returns:**
- `pricing_type`: `FromAEGateway`
- `available` (`Y`/`N`), `check_in`, `check_out`
- `base_rate`: stay total, before tax
- `taxes`, `fees`
- `amountCharged`: deposit ResNexus will take at booking
- `unit_group_id` or `unit_id`
- `booking_link`: comparison only
- `currency`, `occupancy`, `num_adults`, `num_children`
- `rate_for_date_list[]`
- `rate_adjustment`: resellers only, hidden

**Notes:**
- No pets, guest types 3–6, add-ons or promo codes can be passed, so the quote **never includes pet fees** or promotions.
- `base_rate` always equals the sum of the nightly rates. There's no length-of-stay discount line.
- `amountCharged` comes from the property's deposit settings and often differs from the policy text (see 3.2). Daisy recalculates the deposit with `applyInitialDepositPolicyToResnexusQuote` (`src/resNexus/utils/helper.ts`) when the hotel has an `initial_deposit_policy` configured.

### 5.2 `addreservation`: create a booking (POST)

**Body:**

| Field | Required | Notes |
|---|---|---|
| `business_id` | yes | |
| `check_in`, `check_out` | yes | |
| `unit_id` **or** `unit_group_id` | yes (one) | With a group, ResNexus assigns a unit |
| `num_adults` | yes | Can change the rate |
| `num_children` | no | Default 0 |
| `customer` | yes | `first_name`, `last_name`, `phone_number`, `email`, `address` {`address_line`, `city`, `state_or_province`, `postal_code`, `country`} |
| card fields | no | `card_name`, `card_number`, `card_cvv`, `expire_month`, `expire_year`. **Only with a current PCI attestation on file with ResNexus.** Leave them out unless the property should charge the card. |
| `external_id` | yes in practice | Our ID, ≤ 25 characters. **Needed to modify or cancel later.** |
| `notes_from_partner` | no | Free text shown to the property in the reservation notes |
| `quote` | not documented for add | Daisy sends a modified quote when there's a discount or pets. ResNexus prices from its own rates and ignores it. |

**Returns:** the request fields + `reservation_id` (the ResNexus ID) + `quote` (`pricing_type` = `DirectQuote`), with `action: Create`.

**There's no field for:**
- pets or guest types 3–6;
- add-ons or fee lines, so a pet fee can't be added;
- promo codes or rate plans;
- a price override.

ResNexus's own example puts `Pets: 2` and vehicle details in `notes_from_partner`. Daisy does the same:
- **ResNexus-payment hotels:** daisy writes "Pet fee to collect at property = $X" into the notes (`generateResNexusPetNotes`).
- **Stripe hotels:** Dextr collects the pet fee itself and writes a summary in the partner notes.

### 5.3 `modifyreservation`: change dates, unit or guests (POST)

**Body:** the same fields as `addreservation`, plus an optional `quote`. You can only modify reservations **you created**, matched by `external_id`.

**Quote rule:**
- Moving to **entirely new dates** works without a quote.
- **Adding or removing dates** from the existing stay needs a `quote` object from `getquote`. Without it the call returns an "itinerary unavailable" error.

**Returns:** like add, with `action: Modify`.

### 5.4 `cancelreservation`: cancel (POST)

**Body:** `business_id`, `external_id`. You can only cancel reservations **you created**.

**Returns:** `external_id`, `reservation_id`, `action: Cancel`.

**Note:** refunds and penalties follow the property's own cancellation policy or agreement. The API doesn't compute or return a refund amount.

---

## 6. Revenue Management-only endpoints (not available to us)

### 6.1 `getreservation`: reservation history (deprecated; retired in 2027)

**Params:** `business_id` + optional filters: `unit_group_id`, `reservation_start_date`, `reservation_end_date` (last night), `reserved_after`, `reserved_before`, `modified_after`, `status` (Reserved / Cancelled / Blocked; case-sensitive).

**Returns** `reservations[]` with:
- `reservation_id`, `unit_group_id`, `unit_id`
- `start_date`, `end_date`, `reserved_on`, `total_nights`
- `grand_total`, `group_cost`, `total_fees`, `total_taxes`
- `status`

**Notes:** data is synced daily in batches; it's meant for analytics, not live tracking. Our OTA account gets **401**. There is **no endpoint to read back a reservation we created**, so daisy keeps its own record (the `reservation_id` from add, plus `external_id`).

### 6.2 `setrates`: write nightly rates for a unit group (POST)

**Body:** `business_id`, `unit_group_id`, and `rates[]`. Each rate object has:
- `rate`, `start`, `end` (inclusive)
- optional per-type pricing:
  - `adults_included_in_rate`, `extra_adult_rate`
  - `children_included_in_rate`, `extra_child_rate`
  - `guest_3…6_included_in_rate`, `extra_guest_3…6_rate`
- `UseExactRate`: optional, from Oct 2026

**Returns** the rates as stored, plus `success`.
- `success: false` can mean nothing was saved (validation failed) **or** a partial write.
- Existing rates are overwritten only where the new range fully covers them.

**Why it matters:** this is the only place the docs price guest types 3–6, such as an `extra_guest_3_rate` for pets. ResNexus says the AE endpoints "will receive updates to report on extra guest details in the future". So per-pet pricing exists in ResNexus, but OTA partners can't send a pet count when booking yet.

---

## 7. What the API can't do

| Need | Possible? | Workaround |
|---|---|---|
| Structured pet policy or pet fee | No | Parse the policy text; use Dextr `pet_fee_configuration` / `pet_policy_configuration` |
| Send pet count / charge pet fee on a booking | No | `notes_from_partner` + collect at the property, or collect through Dextr's own payment provider |
| Structured deposit or cancellation rules | No | Parse the policy text; use Dextr `initial_deposit_policy` |
| Promotions, packages, promo codes, rate plans | No | Spot price dips in `getcalendar`; the booking engine link shows specials |
| Read back a reservation we made | No (getreservation is RM-only and deprecated) | Keep our own record (`reservation_id`, `external_id`) |
| Add-ons (Jeep, firepit, parking) on a room booking | No (they're separate unit groups, one per reservation) | Separate reservation or notes |
| Channel rate adjustment | Hidden | Ask ResNexus (resellers only) |
| Refund amount on cancel | No | Apply the policy ourselves |

---

## 8. Typical booking flow (how daisy uses it)

```
getunitgroups  ─► room-type catalogue (names, capacity, images)
getcalendar    ─► min-stay + nightly prices
getAllAvailability(business_id, start, last_night, num_adults, num_children)
               ─► which room types are free + total price for the stay
                  (when num_pets > 0, daisy filters to pet_policy_configuration.pet_friendly_unit_group_ids)
getquote(unit_group_id, check_in, check_out, adults, children)
               ─► exact price, taxes, amountCharged (deposit)
addreservation(customer, unit_group_id, dates, external_id, notes_from_partner[, card])
               ─► reservation_id
modifyreservation / cancelreservation (by external_id)
```

---

## 9. Quirks we hit

1. Auth needs the username and passkey **URL-encoded** before base64, as daisy does.
2. `getAllAvailability` **requires** `num_adults`. Without it you get "Missing NumAdults".
3. `end_date` in availability, calendar and rates is the **last night**, not the check-out day.
4. `default_rate` everywhere is deprecated and returns 0.
5. `amountCharged` doesn't always match the property's written deposit policy.
6. `getlowestrate` can return parking, firepits or tent sites as the "lowest rate".
7. Unit groups include non-lodging items (Jeeps, trailers, parking, firepits).
8. `getpolicies` text is unstructured, sometimes HTML, and the same rule can sit in different fields at different properties.
9. `phone` and `email` in `getbusinesses` are blank unless the property accepted us specifically.
10. Never test write endpoints (`addreservation`, `modifyreservation`, `cancelreservation`) on live properties. Use sandbox **16609**.
