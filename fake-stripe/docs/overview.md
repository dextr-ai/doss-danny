# Overview

fake-stripe is a local payment service that behaves like Stripe in test mode. It speaks Stripe's REST API, so the official `stripe` SDK works against it. Nothing here moves real money.

# Amounts and currency

All amounts are integers in the smallest currency unit: cents for USD. $45.50 is `4550`. The default currency is `usd`.

# Authentication

Send the secret key as `Authorization: Bearer sk_test_...` (or as the Basic auth username). A wrong or missing key returns 401 with Stripe's error format.

# Errors

Errors look like Stripe's: `{"error": {"type": "invalid_request_error", "message": "...", "code": "resource_missing", "param": "id"}}`. Card problems use type `card_error` with codes such as `card_declined`, `incorrect_cvc`, `expired_card`.

# Idempotency

Send an `Idempotency-Key` header on POST requests. Repeating the same key on the same path returns the first response instead of creating a second object.

# Lists and pagination

List methods return `{object: "list", data, has_more, url}`, newest first. Use `limit` (1-100), `starting_after` and `ending_before` (object ids), and `created[gte]` / `created[lte]` (Unix seconds).

# Differences from Stripe

- Only one-time payments (`mode=payment`); no subscriptions, invoices, Connect, Treasury, Atlas or Directory.
- Checkout sessions may expire sooner than 30 minutes, so unpaid flows can be tested quickly.
- Fees are Stripe's standard 2.9% + 30c on each successful charge.
- Data lives in a local SQLite file.
