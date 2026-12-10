// Every API method this service implements, described once. The MCP tools search it, explain it and use it to
// route reads and writes; names follow Stripe's (resource.action).

export type Param = { name: string; type: string; required?: boolean; description: string };
export type Method = { id: string; http: 'GET' | 'POST' | 'DELETE'; path: string; summary: string; params: Param[] };

const meta: Param = { name: 'metadata', type: 'object<string,string>', description: 'Key-value pairs (up to 50); set a key to "" to remove it.' };
const listParams: Param[] = [
  { name: 'limit', type: 'integer', description: 'How many to return, 1-100 (default 10).' },
  { name: 'starting_after', type: 'string', description: 'Cursor: an object id; returns the page after it.' },
  { name: 'ending_before', type: 'string', description: 'Cursor: an object id; returns the page before it.' },
  { name: 'created', type: 'object', description: 'Filter by creation time: {gte, gt, lte, lt} (Unix seconds).' },
];
const id = (what: string): Param => ({ name: 'id', type: 'string', required: true, description: `The ${what} id.` });
const expand: Param = { name: 'expand', type: 'string[]', description: 'Fields to expand into full objects, e.g. ["line_items", "payment_intent"].' };
const lineItems: Param = {
  name: 'line_items',
  type: 'array',
  required: true,
  description: 'Items: [{price: "price_..." | price_data: {currency, unit_amount (cents), product_data: {name}}, quantity}].',
};

export const METHODS: Method[] = [
  { id: 'account.retrieve', http: 'GET', path: '/v1/account', summary: 'The account: business name, email, currency.', params: [] },

  { id: 'customers.create', http: 'POST', path: '/v1/customers', summary: 'Create a customer.', params: [{ name: 'email', type: 'string', description: 'Email.' }, { name: 'name', type: 'string', description: 'Full name.' }, { name: 'phone', type: 'string', description: 'Phone.' }, { name: 'description', type: 'string', description: 'Note.' }, meta] },
  { id: 'customers.retrieve', http: 'GET', path: '/v1/customers/{id}', summary: 'Get a customer.', params: [id('customer')] },
  { id: 'customers.update', http: 'POST', path: '/v1/customers/{id}', summary: 'Update a customer.', params: [id('customer'), { name: 'email', type: 'string', description: 'Email.' }, { name: 'name', type: 'string', description: 'Name.' }, { name: 'phone', type: 'string', description: 'Phone.' }, meta] },
  { id: 'customers.list', http: 'GET', path: '/v1/customers', summary: 'List customers, newest first.', params: [...listParams, { name: 'email', type: 'string', description: 'Only customers with this email.' }] },
  { id: 'customers.delete', http: 'DELETE', path: '/v1/customers/{id}', summary: 'Delete a customer.', params: [id('customer')] },

  { id: 'products.create', http: 'POST', path: '/v1/products', summary: 'Create a product (something you sell).', params: [{ name: 'name', type: 'string', required: true, description: 'Name shown at checkout.' }, { name: 'description', type: 'string', description: 'Description.' }, { name: 'default_price_data', type: 'object', description: '{currency, unit_amount}: also create its price.' }, meta] },
  { id: 'products.retrieve', http: 'GET', path: '/v1/products/{id}', summary: 'Get a product.', params: [id('product')] },
  { id: 'products.update', http: 'POST', path: '/v1/products/{id}', summary: 'Update a product (name, active, metadata).', params: [id('product'), { name: 'name', type: 'string', description: 'Name.' }, { name: 'active', type: 'boolean', description: 'Whether it can be sold.' }, meta] },
  { id: 'products.list', http: 'GET', path: '/v1/products', summary: 'List products.', params: [...listParams, { name: 'active', type: 'boolean', description: 'Only active or inactive.' }] },

  { id: 'prices.create', http: 'POST', path: '/v1/prices', summary: 'Create a one-time price for a product.', params: [{ name: 'product', type: 'string', required: true, description: 'Product id (or product_data: {name}).' }, { name: 'currency', type: 'string', required: true, description: 'e.g. usd.' }, { name: 'unit_amount', type: 'integer', required: true, description: 'Amount in cents.' }, { name: 'nickname', type: 'string', description: 'Internal name.' }, meta] },
  { id: 'prices.retrieve', http: 'GET', path: '/v1/prices/{id}', summary: 'Get a price.', params: [id('price')] },
  { id: 'prices.list', http: 'GET', path: '/v1/prices', summary: 'List prices.', params: [...listParams, { name: 'product', type: 'string', description: 'Only prices of this product.' }] },

  { id: 'payment_links.create', http: 'POST', path: '/v1/payment_links', summary: 'Create a reusable payment link for prices (anyone with the link can pay).', params: [{ ...lineItems, description: 'Items: [{price: "price_...", quantity}].' }, meta] },
  { id: 'payment_links.retrieve', http: 'GET', path: '/v1/payment_links/{id}', summary: 'Get a payment link.', params: [id('payment link')] },
  { id: 'payment_links.update', http: 'POST', path: '/v1/payment_links/{id}', summary: 'Turn a payment link on or off, or change its metadata.', params: [id('payment link'), { name: 'active', type: 'boolean', description: 'false stops new payments.' }, meta] },
  { id: 'payment_links.list', http: 'GET', path: '/v1/payment_links', summary: 'List payment links.', params: [...listParams, { name: 'active', type: 'boolean', description: 'Only active or inactive.' }] },
  { id: 'payment_links.line_items', http: 'GET', path: '/v1/payment_links/{id}/line_items', summary: 'The items on a payment link.', params: [id('payment link')] },

  { id: 'checkout.sessions.create', http: 'POST', path: '/v1/checkout/sessions', summary: 'Create a one-off hosted checkout page (url) for a payment; the usual way to send a guest a link for a specific amount.', params: [{ name: 'mode', type: 'string', required: true, description: '"payment".' }, lineItems, { name: 'success_url', type: 'string', description: 'Where to send the payer after paying ({CHECKOUT_SESSION_ID} is replaced).' }, { name: 'cancel_url', type: 'string', description: 'Back link.' }, { name: 'customer', type: 'string', description: 'Customer id.' }, { name: 'customer_email', type: 'string', description: 'Prefill email.' }, { name: 'client_reference_id', type: 'string', description: 'Your reference (e.g. a booking id).' }, { name: 'expires_at', type: 'integer', description: 'Unix seconds; up to 24h ahead (default 24h). Shorter is allowed in this test service.' }, { name: 'payment_intent_data', type: 'object', description: '{description, metadata} for the payment.' }, meta] },
  { id: 'checkout.sessions.retrieve', http: 'GET', path: '/v1/checkout/sessions/{id}', summary: 'Get a checkout session: status (open/complete/expired), payment_status (unpaid/paid), url.', params: [id('checkout session'), expand] },
  { id: 'checkout.sessions.list', http: 'GET', path: '/v1/checkout/sessions', summary: 'List checkout sessions.', params: [...listParams, { name: 'status', type: 'string', description: 'open | complete | expired.' }, { name: 'payment_intent', type: 'string', description: 'By payment.' }, { name: 'payment_link', type: 'string', description: 'By payment link.' }, { name: 'customer', type: 'string', description: 'By customer.' }] },
  { id: 'checkout.sessions.expire', http: 'POST', path: '/v1/checkout/sessions/{id}/expire', summary: 'Expire an open checkout session so it can no longer be paid.', params: [id('checkout session')] },
  { id: 'checkout.sessions.line_items', http: 'GET', path: '/v1/checkout/sessions/{id}/line_items', summary: 'The items on a checkout session.', params: [id('checkout session')] },

  { id: 'payment_intents.retrieve', http: 'GET', path: '/v1/payment_intents/{id}', summary: 'Get a payment: status, amount_received, last_payment_error (e.g. incorrect_cvc).', params: [id('payment intent'), expand] },
  { id: 'payment_intents.list', http: 'GET', path: '/v1/payment_intents', summary: 'List payments.', params: [...listParams, { name: 'customer', type: 'string', description: 'By customer.' }] },
  { id: 'charges.retrieve', http: 'GET', path: '/v1/charges/{id}', summary: 'Get a charge (one card attempt).', params: [id('charge')] },
  { id: 'charges.list', http: 'GET', path: '/v1/charges', summary: 'List charges.', params: [...listParams, { name: 'payment_intent', type: 'string', description: 'By payment.' }] },

  { id: 'refunds.create', http: 'POST', path: '/v1/refunds', summary: 'Refund a payment, fully or partly.', params: [{ name: 'payment_intent', type: 'string', description: 'The payment to refund (or charge).' }, { name: 'charge', type: 'string', description: 'The charge to refund.' }, { name: 'amount', type: 'integer', description: 'Cents; default the rest of the charge.' }, { name: 'reason', type: 'string', description: 'duplicate | fraudulent | requested_by_customer.' }, meta] },
  { id: 'refunds.retrieve', http: 'GET', path: '/v1/refunds/{id}', summary: 'Get a refund.', params: [id('refund')] },
  { id: 'refunds.list', http: 'GET', path: '/v1/refunds', summary: 'List refunds.', params: [...listParams, { name: 'payment_intent', type: 'string', description: 'By payment.' }, { name: 'charge', type: 'string', description: 'By charge.' }] },

  { id: 'balance.retrieve', http: 'GET', path: '/v1/balance', summary: 'Money available, after fees and refunds.', params: [] },
  { id: 'balance_transactions.list', http: 'GET', path: '/v1/balance_transactions', summary: 'Every movement of money (charges and refunds, with fees).', params: [...listParams, { name: 'type', type: 'string', description: 'charge | refund.' }] },

  { id: 'events.list', http: 'GET', path: '/v1/events', summary: 'What happened, newest first (e.g. checkout.session.completed).', params: [...listParams, { name: 'type', type: 'string', description: 'Event type; a trailing * matches a prefix, e.g. "checkout.session.*".' }] },
  { id: 'events.retrieve', http: 'GET', path: '/v1/events/{id}', summary: 'Get an event.', params: [id('event')] },

  { id: 'webhook_endpoints.create', http: 'POST', path: '/v1/webhook_endpoints', summary: 'Send events to a URL (returns the signing secret once).', params: [{ name: 'url', type: 'string', required: true, description: 'Where to POST events.' }, { name: 'enabled_events', type: 'string[]', required: true, description: 'Event types, or ["*"].' }, { name: 'description', type: 'string', description: 'Note.' }, meta] },
  { id: 'webhook_endpoints.retrieve', http: 'GET', path: '/v1/webhook_endpoints/{id}', summary: 'Get a webhook endpoint.', params: [id('webhook endpoint')] },
  { id: 'webhook_endpoints.update', http: 'POST', path: '/v1/webhook_endpoints/{id}', summary: 'Change a webhook endpoint (url, events, disabled).', params: [id('webhook endpoint'), { name: 'url', type: 'string', description: 'URL.' }, { name: 'enabled_events', type: 'string[]', description: 'Event types.' }, { name: 'disabled', type: 'boolean', description: 'Pause it.' }] },
  { id: 'webhook_endpoints.list', http: 'GET', path: '/v1/webhook_endpoints', summary: 'List webhook endpoints.', params: listParams },
  { id: 'webhook_endpoints.delete', http: 'DELETE', path: '/v1/webhook_endpoints/{id}', summary: 'Delete a webhook endpoint.', params: [id('webhook endpoint')] },
];

/** Methods matching a free-text query, best first. */
export function searchMethods(query: string): Method[] {
  const words = query.toLowerCase().split(/[^a-z0-9_]+/).filter(Boolean);
  const score = (m: Method) => {
    const hay = `${m.id} ${m.path} ${m.summary}`.toLowerCase().replace(/_/g, ' ');
    return words.reduce((s, w) => s + (hay.includes(w.replace(/_/g, ' ')) ? 1 : 0) + (m.id.includes(w) ? 1 : 0), 0);
  };
  return METHODS.map((m) => ({ m, s: score(m) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.m);
}

/** A method by its id ("customers.list") or by "GET /v1/customers". */
export function findMethod(name: string): Method | undefined {
  const n = name.trim();
  const byId = METHODS.find((m) => m.id === n);
  if (byId) return byId;
  const [http, path] = n.split(/\s+/);
  return METHODS.find((m) => m.http === http?.toUpperCase() && m.path === path);
}
