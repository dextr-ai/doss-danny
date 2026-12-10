# Webhooks

Register a URL with `POST /v1/webhook_endpoints` (`url`, `enabled_events[]`, or `["*"]` for everything). The response includes the signing `secret` (`whsec_...`) once.

Each event is POSTed as JSON with a `Stripe-Signature: t=<unix time>,v1=<signature>` header, where the signature is HMAC-SHA256 of `"<t>.<raw body>"` with the endpoint secret. Verify it with the official SDK: `stripe.webhooks.constructEvent(rawBody, signatureHeader, secret)`. Failed deliveries are retried a few times.

# Event types

- checkout.session.completed: the payer paid (session `payment_status=paid`).
- checkout.session.expired: the session expired unpaid.
- payment_intent.succeeded / payment_intent.payment_failed / payment_intent.canceled
- charge.succeeded / charge.failed / charge.refunded
- refund.created
- customer.created / customer.updated / customer.deleted, product.created, price.created

`GET /v1/events` lists past events (filter with `type`, e.g. `checkout.session.*`).
