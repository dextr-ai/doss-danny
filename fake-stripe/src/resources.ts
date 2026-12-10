import { arr, badParam, bool, int, mergeMetadata, missing, newId, now, required, str, strings, StripeError, withLock, type Obj, type Params, type Store } from './core.js';
import { emit } from './events.js';

// Stripe's objects and what each API call does to them. Amounts are in the smallest currency unit (cents).

export type Config = { publicUrl: string; accountName: string; accountEmail: string; currency: string };

// ---- lists ----

/** Stripe-style list: newest first, `limit` (1-100), `starting_after` / `ending_before` cursors, `created[gte|lte|gt|lt]`. */
export async function list(store: Store, type: string, p: Params, url: string, match: (o: Obj) => boolean = () => true) {
  const limit = int(p, 'limit') ?? 10;
  if (limit < 1 || limit > 100) throw badParam('limit', 'limit must be between 1 and 100.');
  const created = (p.created ?? {}) as Params;
  const inRange = (o: Obj) =>
    (created.gte === undefined || o.created >= Number(created.gte)) &&
    (created.gt === undefined || o.created > Number(created.gt)) &&
    (created.lte === undefined || o.created <= Number(created.lte)) &&
    (created.lt === undefined || o.created < Number(created.lt));
  let all = (await store.all(type)).filter((o) => match(o) && inRange(o));
  const after = str(p, 'starting_after');
  const before = str(p, 'ending_before');
  if (after) {
    const i = all.findIndex((o) => o.id === after);
    if (i < 0) throw missing(type, after);
    all = all.slice(i + 1);
  } else if (before) {
    const i = all.findIndex((o) => o.id === before);
    if (i < 0) throw missing(type, before);
    all = all.slice(Math.max(0, i - limit), i);
  }
  return { object: 'list', url, has_more: all.length > limit, data: all.slice(0, limit) };
}

async function getOf(store: Store, type: string, id: string): Promise<Obj> {
  const o = await store.get(id);
  if (!o || o.object !== type) throw missing(type, id);
  return o;
}
const base = (prefix: string, object: string, extra: Params): Obj => ({ id: newId(prefix), object, created: now(), livemode: false, ...extra });

// ---- account ----

export const account = (cfg: Config) => ({
  id: 'acct_fake000000000000000000',
  object: 'account',
  business_profile: { name: cfg.accountName, support_email: cfg.accountEmail, url: null },
  charges_enabled: true,
  payouts_enabled: true,
  country: 'US',
  default_currency: cfg.currency,
  email: cfg.accountEmail,
  type: 'standard',
  livemode: false,
  settings: { dashboard: { display_name: cfg.accountName, timezone: 'Etc/UTC' } },
});

// ---- customers ----

export async function createCustomer(store: Store, p: Params) {
  const c = base('cus', 'customer', {
    email: str(p, 'email') ?? null,
    name: str(p, 'name') ?? null,
    phone: str(p, 'phone') ?? null,
    description: str(p, 'description') ?? null,
    metadata: mergeMetadata({}, p.metadata),
  });
  await store.put(c);
  await emit(store, 'customer.created', c);
  return c;
}
export async function updateCustomer(store: Store, id: string, p: Params) {
  const c = await getOf(store, 'customer', id);
  for (const k of ['email', 'name', 'phone', 'description']) if (p[k] !== undefined) c[k] = str(p, k) ?? null;
  c.metadata = mergeMetadata(c.metadata as Record<string, string>, p.metadata);
  await store.put(c);
  await emit(store, 'customer.updated', c);
  return c;
}
export async function deleteCustomer(store: Store, id: string) {
  const c = await getOf(store, 'customer', id);
  await store.db.execute({ sql: 'DELETE FROM objects WHERE id = ?', args: [id] });
  await emit(store, 'customer.deleted', c);
  return { id, object: 'customer', deleted: true };
}

// ---- products and prices ----

export async function createProduct(store: Store, p: Params) {
  const name = str(p, 'name');
  if (!name) throw required('name');
  const prod = base('prod', 'product', { name, description: str(p, 'description') ?? null, active: bool(p, 'active') ?? true, default_price: null, metadata: mergeMetadata({}, p.metadata), updated: now() });
  await store.put(prod);
  await emit(store, 'product.created', prod);
  if (p.default_price_data && typeof p.default_price_data === 'object') {
    const price = await createPrice(store, { ...(p.default_price_data as Params), product: prod.id });
    prod.default_price = price.id;
    await store.put(prod);
  }
  return prod;
}
export async function updateProduct(store: Store, id: string, p: Params) {
  const prod = await getOf(store, 'product', id);
  for (const k of ['name', 'description']) if (p[k] !== undefined) prod[k] = str(p, k) ?? null;
  if (p.active !== undefined) prod.active = bool(p, 'active');
  prod.metadata = mergeMetadata(prod.metadata as Record<string, string>, p.metadata);
  prod.updated = now();
  await store.put(prod);
  await emit(store, 'product.updated', prod);
  return prod;
}

export async function createPrice(store: Store, p: Params) {
  const currency = (str(p, 'currency') ?? '').toLowerCase();
  if (!currency) throw required('currency');
  if (!CURRENCIES.has(currency.toUpperCase())) throw badParam('currency', `Invalid currency: ${currency}. Use a three-letter ISO code such as usd.`);
  const unit_amount = int(p, 'unit_amount');
  if (unit_amount === undefined) throw required('unit_amount');
  if (unit_amount < 0) throw badParam('unit_amount', 'unit_amount must be 0 or more.');
  let product = str(p, 'product');
  if (!product && p.product_data && typeof p.product_data === 'object') product = (await createProduct(store, p.product_data as Params)).id;
  if (!product) throw required('product');
  await getOf(store, 'product', product);
  if (p.recurring) throw badParam('recurring', 'This test service only supports one-time prices.');
  const price = base('price', 'price', { product, currency, unit_amount, unit_amount_decimal: String(unit_amount), type: 'one_time', active: bool(p, 'active') ?? true, nickname: str(p, 'nickname') ?? null, metadata: mergeMetadata({}, p.metadata), recurring: null });
  await store.put(price);
  await emit(store, 'price.created', price);
  return price;
}

const CURRENCIES = new Set(Intl.supportedValuesOf('currency'));

// ---- line items (shared by payment links and checkout sessions) ----

type LineItem = { id: string; object: 'item'; description: string; quantity: number; currency: string; amount_subtotal: number; amount_total: number; price: Obj };

async function lineItems(store: Store, p: Params, param = 'line_items'): Promise<LineItem[]> {
  const items = arr(p, param);
  if (!items.length) throw required(param);
  const out: LineItem[] = [];
  for (const [i, li] of items.entries()) {
    const quantity = int(li, 'quantity') ?? 1;
    if (quantity < 1) throw badParam(`${param}[${i}][quantity]`, 'quantity must be at least 1.');
    let price: Obj;
    const priceId = str(li, 'price');
    if (priceId) price = await getOf(store, 'price', priceId);
    else if (li.price_data && typeof li.price_data === 'object') {
      const pd = li.price_data as Params;
      const product = str(pd, 'product') ?? (pd.product_data ? (await createProduct(store, pd.product_data as Params)).id : undefined);
      if (!product) throw required(`${param}[${i}][price_data][product_data]`);
      price = await createPrice(store, { currency: pd.currency, unit_amount: pd.unit_amount, product });
    } else throw required(`${param}[${i}][price]`);
    const prod = await store.get(String(price.product));
    const amount = Number(price.unit_amount) * quantity;
    out.push({ id: newId('li'), object: 'item', description: String(prod?.name ?? 'Item'), quantity, currency: String(price.currency), amount_subtotal: amount, amount_total: amount, price });
  }
  if (new Set(out.map((x) => x.currency)).size > 1) throw badParam(param, 'All line items must use the same currency.');
  return out;
}
const itemsList = (items: LineItem[], url: string) => ({ object: 'list', url, has_more: false, data: items });

// ---- payment links ----

export async function createPaymentLink(store: Store, cfg: Config, p: Params) {
  const items = await lineItems(store, p);
  const id = newId('plink');
  const link: Obj = {
    id,
    object: 'payment_link',
    created: now(),
    livemode: false,
    active: true,
    currency: items[0].currency,
    url: `${cfg.publicUrl}/pay/${id}`,
    metadata: mergeMetadata({}, p.metadata),
    after_completion: p.after_completion ?? { type: 'hosted_confirmation', hosted_confirmation: { custom_message: null } },
    line_items_data: items, // kept for new sessions; served through /line_items
  };
  await store.put(link);
  return publicLink(link);
}
const publicLink = (l: Obj) => {
  const { line_items_data: _x, ...rest } = l;
  return rest;
};
export async function getPaymentLink(store: Store, id: string) {
  return publicLink(await getOf(store, 'payment_link', id));
}
export async function updatePaymentLink(store: Store, id: string, p: Params) {
  const l = await getOf(store, 'payment_link', id);
  if (p.active !== undefined) l.active = bool(p, 'active');
  l.metadata = mergeMetadata(l.metadata as Record<string, string>, p.metadata);
  await store.put(l);
  return publicLink(l);
}
export async function paymentLinkItems(store: Store, id: string) {
  const l = await getOf(store, 'payment_link', id);
  return itemsList(l.line_items_data as LineItem[], `/v1/payment_links/${id}/line_items`);
}

// ---- checkout sessions ----

const DAY = 24 * 60 * 60;

export async function createCheckoutSession(store: Store, cfg: Config, p: Params, fromLink?: Obj) {
  const mode = str(p, 'mode') ?? (fromLink ? 'payment' : undefined);
  if (!mode) throw required('mode');
  if (mode !== 'payment') throw badParam('mode', 'This test service only supports mode=payment.');
  const items = fromLink ? (fromLink.line_items_data as LineItem[]) : await lineItems(store, p);
  const expires_at = int(p, 'expires_at') ?? now() + DAY;
  // Real Stripe needs 30 minutes to 24 hours; shorter expiries are allowed here so unpaid flows can be tested.
  if (expires_at <= now()) throw badParam('expires_at', 'expires_at must be in the future.');
  if (expires_at > now() + DAY) throw badParam('expires_at', 'expires_at can be at most 24 hours from now.');
  const customer = str(p, 'customer');
  if (customer) await getOf(store, 'customer', customer);
  const total = items.reduce((s, i) => s + i.amount_total, 0);
  const id = newId('cs_test');
  const session: Obj = {
    id,
    object: 'checkout.session',
    created: now(),
    livemode: false,
    mode,
    status: 'open',
    payment_status: 'unpaid',
    amount_subtotal: total,
    amount_total: total,
    currency: items[0].currency,
    customer: customer ?? null,
    customer_email: str(p, 'customer_email') ?? null,
    customer_details: null,
    client_reference_id: str(p, 'client_reference_id') ?? null,
    expires_at,
    metadata: mergeMetadata(fromLink ? (fromLink.metadata as Record<string, string>) : {}, fromLink ? undefined : p.metadata),
    payment_intent: null,
    payment_link: fromLink?.id ?? null,
    success_url: str(p, 'success_url') ?? null,
    cancel_url: str(p, 'cancel_url') ?? null,
    url: `${cfg.publicUrl}/c/pay/${id}`,
    payment_intent_data: p.payment_intent_data ?? null,
    line_items_data: items,
  };
  await store.put(session);
  return publicSession(session);
}
export const publicSession = (s: Obj) => {
  const { line_items_data: _x, payment_intent_data: _y, ...rest } = s;
  return rest as Obj;
};
export const getSessionRaw = (store: Store, id: string) => getOf(store, 'checkout.session', id);
export async function sessionItems(store: Store, id: string) {
  const s = await getOf(store, 'checkout.session', id);
  return itemsList(s.line_items_data as LineItem[], `/v1/checkout/sessions/${id}/line_items`);
}
export const expireSession = (store: Store, id: string) => withLock(`session:${id}`, () => expireNow(store, id));
async function expireNow(store: Store, id: string) {
  const s = await getOf(store, 'checkout.session', id);
  if (s.status !== 'open') throw new StripeError(400, `Only Checkout Sessions with a status in ["open"] can be expired. This Checkout Session has a status of "${s.status}".`);
  s.status = 'expired';
  s.url = null;
  await store.put(s);
  if (s.payment_intent) {
    const pi = await store.get(String(s.payment_intent));
    if (pi && pi.status !== 'succeeded') {
      pi.status = 'canceled';
      pi.canceled_at = now();
      pi.cancellation_reason = 'abandoned';
      await store.put(pi);
      await emit(store, 'payment_intent.canceled', pi);
    }
  }
  const out = publicSession(s);
  await emit(store, 'checkout.session.expired', out);
  return out;
}
/** Expires every open session whose time is up (run on a timer). */
export async function expireDue(store: Store) {
  const due = (await store.all('checkout.session')).filter((s) => s.status === 'open' && Number(s.expires_at) <= now());
  for (const s of due) await expireSession(store, s.id).catch(() => undefined);
  return due.length;
}

// ---- payment intents, charges, refunds, balance ----

export async function refund(store: Store, p: Params) {
  // Checked before anything is written; one refund at a time per charge, so they can't add up to more than was paid.
  const reason = str(p, 'reason') ?? null;
  if (reason && !['duplicate', 'fraudulent', 'requested_by_customer'].includes(reason)) throw badParam('reason', 'Invalid reason.');
  const metadata = mergeMetadata({}, p.metadata);
  let chargeId = str(p, 'charge');
  const piId = str(p, 'payment_intent');
  if (!chargeId && !piId) throw required('charge');
  if (!chargeId) {
    const pi = await getOf(store, 'payment_intent', piId!);
    if (!pi.latest_charge) throw new StripeError(400, `PaymentIntent ${piId} has no successful charge to refund.`, 'invalid_request_error', 'charge_not_refundable');
    chargeId = String(pi.latest_charge);
  }
  return withLock(`charge:${chargeId}`, () => refundCharge(store, chargeId!, p, reason, metadata));
}

async function refundCharge(store: Store, chargeId: string, p: Params, reason: string | null, metadata: Record<string, string>) {
  const ch = await getOf(store, 'charge', chargeId);
  const left = Number(ch.amount_captured) - Number(ch.amount_refunded);
  const amount = int(p, 'amount') ?? left;
  if (amount <= 0) throw badParam('amount', 'amount must be greater than 0.');
  if (amount > left) throw new StripeError(400, `Refund amount ($${(amount / 100).toFixed(2)}) is greater than unrefunded amount on charge ($${(left / 100).toFixed(2)})`, 'invalid_request_error', 'amount_too_large', 'amount');
  const txn = await balanceTxn(store, -amount, String(ch.currency), 'refund', `Refund for ${ch.id}`);
  const re = base('re', 'refund', { amount, currency: ch.currency, charge: ch.id, payment_intent: ch.payment_intent, reason, status: 'succeeded', metadata, balance_transaction: txn.id });
  await store.put(re);
  ch.amount_refunded = Number(ch.amount_refunded) + amount;
  ch.refunded = ch.amount_refunded === ch.amount_captured;
  await store.put(ch);
  await emit(store, 'refund.created', re);
  await emit(store, 'charge.refunded', ch);
  return re;
}

export async function balanceTxn(store: Store, amount: number, currency: string, type: 'charge' | 'refund', description: string) {
  const fee = type === 'charge' ? Math.round(amount * 0.029) + 30 : 0; // Stripe's standard 2.9% + 30¢
  const t = base('txn', 'balance_transaction', { amount, currency, fee, net: amount - fee, type, description, status: 'available', available_on: now() });
  await store.put(t);
  return t;
}

export async function balance(store: Store, cfg: Config) {
  const txns = await store.all('balance_transaction');
  const byCurrency = new Map<string, number>();
  for (const t of txns) byCurrency.set(String(t.currency), (byCurrency.get(String(t.currency)) ?? 0) + Number(t.net));
  const available = [...byCurrency].map(([currency, amount]) => ({ amount, currency, source_types: { card: amount } }));
  return { object: 'balance', livemode: false, available: available.length ? available : [{ amount: 0, currency: cfg.currency, source_types: { card: 0 } }], pending: [{ amount: 0, currency: cfg.currency, source_types: { card: 0 } }] };
}

// ---- webhook endpoints ----

export async function createWebhookEndpoint(store: Store, p: Params) {
  const url = str(p, 'url');
  if (!url) throw required('url');
  try {
    new URL(url);
  } catch {
    throw badParam('url', 'Invalid URL.');
  }
  const enabled_events = strings(p, 'enabled_events');
  if (!enabled_events.length) throw required('enabled_events');
  const w = base('we', 'webhook_endpoint', { url, enabled_events, status: 'enabled', secret: newId('whsec'), description: str(p, 'description') ?? null, metadata: mergeMetadata({}, p.metadata), api_version: null });
  await store.put(w);
  return w;
}
export async function getWebhookEndpoint(store: Store, id: string) {
  const { secret: _s, ...w } = await getOf(store, 'webhook_endpoint', id);
  return w;
}
export async function updateWebhookEndpoint(store: Store, id: string, p: Params) {
  const w = await getOf(store, 'webhook_endpoint', id);
  if (p.url !== undefined) w.url = str(p, 'url');
  if (p.enabled_events !== undefined) w.enabled_events = strings(p, 'enabled_events');
  if (p.disabled !== undefined) w.status = bool(p, 'disabled') ? 'disabled' : 'enabled';
  w.metadata = mergeMetadata(w.metadata as Record<string, string>, p.metadata);
  await store.put(w);
  const { secret: _s, ...out } = w;
  return out;
}
export async function deleteWebhookEndpoint(store: Store, id: string) {
  await getOf(store, 'webhook_endpoint', id);
  await store.db.execute({ sql: 'DELETE FROM objects WHERE id = ?', args: [id] });
  return { id, object: 'webhook_endpoint', deleted: true };
}

export { getOf };
