# Checkout sessions

A checkout session is a hosted payment page for a specific amount. Create one with `POST /v1/checkout/sessions` (method `checkout.sessions.create`), `mode=payment`, and `line_items`: either `price` (an existing price id) or `price_data` (`currency`, `unit_amount` in cents, `product_data[name]`) with a `quantity`. The response has a `url` to send to the payer.

Status: `open` until paid (`complete`, `payment_status=paid`) or expired (`expired`). Set `expires_at` (Unix seconds, up to 24 hours ahead) to limit how long the link works; `POST /v1/checkout/sessions/{id}/expire` ends it early.

Put your own references in `metadata` (for example a booking id) and `client_reference_id`. They come back on the session, its payment intent and in webhook events.

# Retrying a failed card

A failed card attempt (declined, incorrect CVC, expired card) keeps the session open: the payer can try again on the same url. The payment intent's `last_payment_error` says what went wrong (for example `incorrect_cvc`), and a `payment_intent.payment_failed` event is sent. To give the payer a fresh link instead, create a new session.

# Payment links

A payment link is a reusable url for fixed prices (`POST /v1/payment_links` with `line_items[][price]`). Each visit creates a new checkout session. Turn a link off with `active=false`.

# Test cards

Use any future expiry date and any 3-digit CVC.

- 4242 4242 4242 4242: succeeds
- 4000 0000 0000 0002: declined (generic_decline)
- 4000 0000 0000 9995: declined (insufficient_funds)
- 4000 0000 0000 0127: incorrect CVC (incorrect_cvc)
- 4000 0000 0000 0069: expired card (expired_card)
