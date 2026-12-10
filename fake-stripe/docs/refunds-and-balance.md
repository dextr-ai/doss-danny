# Refunds

Refund a payment with `POST /v1/refunds` and `payment_intent` (or `charge`). Leave out `amount` to refund the rest of the charge, or give `amount` in cents for a partial refund. Optional `reason`: duplicate, fraudulent, requested_by_customer. A refund larger than what's left is refused (`amount_too_large`). The charge's `amount_refunded` and `refunded` update, and `charge.refunded` and `refund.created` events are sent.

# Balance

`GET /v1/balance` shows money available after fees and refunds. `GET /v1/balance_transactions` lists each movement: charges (with their fee) and refunds.
