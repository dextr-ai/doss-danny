# fake-stripe

A local payment service that behaves like **Stripe in test mode**: Stripe's REST API (so the official `stripe` SDK
works against it), hosted checkout pages with Stripe's test cards, signed webhooks, and an MCP server with the same
tool names as Stripe's MCP. For building and testing payment flows (for example Dextr's phone agent) without a Stripe
account. Nothing here moves real money.

## Run

```sh
pnpm install
pnpm start          # API + checkout pages on http://127.0.0.1:4120, dashboard at /
pnpm mcp            # MCP server on stdio (talks to the running API)
pnpm test           # tests use the official stripe SDK against the service
```

Settings (environment, or a `.env` file):

| Variable | Default | |
|---|---|---|
| `PORT` / `HOST` | 4120 / 127.0.0.1 | Where the API listens |
| `PUBLIC_URL` | `http://localhost:4120` | Base of checkout URLs sent to payers (put a tunnel or proxy here for phones) |
| `FAKE_STRIPE_SECRET_KEY` | `sk_test_fake_local_only` | The API key clients must send |
| `FAKE_STRIPE_ACCOUNT_NAME` | Test Business | Shown on checkout pages |
| `FAKE_STRIPE_DB` | `file:data/fake-stripe.db` | SQLite file |
| `FAKE_STRIPE_URL` | `http://127.0.0.1:4120` | (MCP) where the API runs |

## Using it from code

```ts
import Stripe from 'stripe';
const stripe = new Stripe(process.env.STRIPE_API_KEY!, { host: '127.0.0.1', port: 4120, protocol: 'http' });
const session = await stripe.checkout.sessions.create({
  mode: 'payment',
  line_items: [{ price_data: { currency: 'usd', unit_amount: 4500, product_data: { name: 'Deposit' } }, quantity: 1 }],
  metadata: { booking: 'dx123' },
});
// send session.url to the payer; listen for checkout.session.completed on your webhook
```

Switching to real Stripe later means changing the key and removing `host`/`port`/`protocol`.

## What's implemented

Account; customers; products; prices (one-time); payment links; checkout sessions (create, retrieve, list, expire,
line items); payment intents and charges (read); refunds; balance and balance transactions; events; webhook endpoints.
See `docs/` (also searchable through the MCP tool `search_stripe_documentation`).

## MCP tools

| Tool | Does |
|---|---|
| `stripe_api_search` | Find API methods by keyword |
| `stripe_api_details` | Parameters of one method |
| `stripe_api_read` | Any GET method (read-only) |
| `stripe_api_write` | Any POST/DELETE method (marked destructive: clients should confirm first) |
| `get_stripe_account_info` | The account |
| `get_balance_summary` | Balance plus money in and out over N days |
| `search_stripe_documentation` | Search `docs/` |

Stripe's Atlas, Treasury and Directory tools are left out; they don't apply to a test payment service.
