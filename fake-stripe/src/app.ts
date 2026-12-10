import { Hono, type Context } from 'hono';
import qs from 'qs';
import { timingSafeEqual } from 'node:crypto';
import { StripeError, type Obj, type Params, type Store } from './core.js';
import { paySession, TEST_CARDS } from './payments.js';
import * as R from './resources.js';

// The HTTP surface: Stripe's /v1 REST API (form-encoded params, Bearer secret key, Stripe errors, idempotency
// keys, `expand`), the hosted checkout and payment-link pages guests open, and a small read-only dashboard.

export type AppConfig = R.Config & { secretKey: string };

const parse = (text: string): Params => qs.parse(text, { depth: 20, arrayLimit: 1000, parameterLimit: 10_000 }) as Params;

const safeEqual = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function createApp(store: Store, cfg: AppConfig) {
  if (!cfg.secretKey) throw new Error('fake-stripe needs a secret key (FAKE_STRIPE_SECRET_KEY)');
  const app = new Hono();

  // ---- API auth: Bearer sk_test_..., or the key as the Basic auth username (both work with Stripe) ----
  app.use('/v1/*', async (c, next) => {
    const h = c.req.header('authorization') ?? '';
    const key = h.startsWith('Bearer ') ? h.slice(7) : h.startsWith('Basic ') ? Buffer.from(h.slice(6), 'base64').toString().split(':')[0] : '';
    if (!cfg.secretKey || !key || !safeEqual(key, cfg.secretKey)) {
      const shown = key ? `${key.slice(0, 8)}${'*'.repeat(Math.max(0, key.length - 12))}${key.slice(-4)}` : '';
      return c.json({ error: { type: 'invalid_request_error', message: key ? `Invalid API Key provided: ${shown}` : 'You did not provide an API key.' } }, 401);
    }
    c.header('request-id', `req_${Math.random().toString(36).slice(2, 16)}`);
    c.header('stripe-version', '2026-11-17.clover');
    await next();
  });

  /** Runs an API handler with Stripe's error format, POST idempotency and `expand`. */
  const api = (fn: (p: Params, c: Context) => Promise<unknown>) => async (c: Context) => {
    const p: Params = c.req.method === 'GET' || c.req.method === 'DELETE' ? parse(new URL(c.req.url).search.slice(1)) : parse(await c.req.text());
    const run = async () => {
      try {
        return { status: 200, body: await expand(store, await fn(p, c), p.expand) };
      } catch (e) {
        if (e instanceof StripeError) return { status: e.status, body: e.body };
        console.error('[fake-stripe]', e);
        return { status: 500, body: { error: { type: 'api_error', message: 'An unexpected error occurred.' } } };
      }
    };
    const key = c.req.method === 'POST' ? c.req.header('idempotency-key') : undefined;
    const out = key ? await store.idempotent(`${c.req.path}:${key}`, JSON.stringify(p), run) : await run();
    if (key) c.header('idempotency-key', key);
    return c.json(out.body as object, out.status as 200);
  };

  const s = store;
  app.get('/v1/account', api(async () => R.account(cfg)));

  app.post('/v1/customers', api((p) => R.createCustomer(s, p)));
  app.get('/v1/customers', api((p) => R.list(s, 'customer', p, '/v1/customers', (o) => !p.email || o.email === p.email)));
  app.get('/v1/customers/:id', api((_p, c) => R.getOf(s, 'customer', c.req.param('id')!)));
  app.post('/v1/customers/:id', api((p, c) => R.updateCustomer(s, c.req.param('id')!, p)));
  app.delete('/v1/customers/:id', api((_p, c) => R.deleteCustomer(s, c.req.param('id')!)));

  app.post('/v1/products', api((p) => R.createProduct(s, p)));
  app.get('/v1/products', api((p) => R.list(s, 'product', p, '/v1/products', (o) => p.active === undefined || String(o.active) === p.active)));
  app.get('/v1/products/:id', api((_p, c) => R.getOf(s, 'product', c.req.param('id')!)));
  app.post('/v1/products/:id', api((p, c) => R.updateProduct(s, c.req.param('id')!, p)));

  app.post('/v1/prices', api((p) => R.createPrice(s, p)));
  app.get('/v1/prices', api((p) => R.list(s, 'price', p, '/v1/prices', (o) => !p.product || o.product === p.product)));
  app.get('/v1/prices/:id', api((_p, c) => R.getOf(s, 'price', c.req.param('id')!)));

  app.post('/v1/payment_links', api((p) => R.createPaymentLink(s, cfg, p)));
  app.get('/v1/payment_links', api(async (p) => {
    const l = await R.list(s, 'payment_link', p, '/v1/payment_links', (o) => p.active === undefined || String(o.active) === p.active);
    return { ...l, data: l.data.map(({ line_items_data: _x, ...rest }) => rest) };
  }));
  app.get('/v1/payment_links/:id', api((_p, c) => R.getPaymentLink(s, c.req.param('id')!)));
  app.post('/v1/payment_links/:id', api((p, c) => R.updatePaymentLink(s, c.req.param('id')!, p)));
  app.get('/v1/payment_links/:id/line_items', api((_p, c) => R.paymentLinkItems(s, c.req.param('id')!)));

  app.post('/v1/checkout/sessions', api((p) => R.createCheckoutSession(s, cfg, p)));
  app.get('/v1/checkout/sessions', api(async (p) => {
    const l = await R.list(s, 'checkout.session', p, '/v1/checkout/sessions', (o) => (!p.payment_intent || o.payment_intent === p.payment_intent) && (!p.payment_link || o.payment_link === p.payment_link) && (!p.status || o.status === p.status) && (!p.customer || o.customer === p.customer));
    return { ...l, data: l.data.map(R.publicSession) };
  }));
  app.get('/v1/checkout/sessions/:id', api(async (_p, c) => R.publicSession(await R.getSessionRaw(s, c.req.param('id')!))));
  app.post('/v1/checkout/sessions/:id/expire', api((_p, c) => R.expireSession(s, c.req.param('id')!)));
  app.get('/v1/checkout/sessions/:id/line_items', api((_p, c) => R.sessionItems(s, c.req.param('id')!)));

  app.get('/v1/payment_intents', api((p) => R.list(s, 'payment_intent', p, '/v1/payment_intents', (o) => !p.customer || o.customer === p.customer)));
  app.get('/v1/payment_intents/:id', api((_p, c) => R.getOf(s, 'payment_intent', c.req.param('id')!)));
  app.get('/v1/charges', api((p) => R.list(s, 'charge', p, '/v1/charges', (o) => !p.payment_intent || o.payment_intent === p.payment_intent)));
  app.get('/v1/charges/:id', api((_p, c) => R.getOf(s, 'charge', c.req.param('id')!)));

  app.post('/v1/refunds', api((p) => R.refund(s, p)));
  app.get('/v1/refunds', api((p) => R.list(s, 'refund', p, '/v1/refunds', (o) => (!p.payment_intent || o.payment_intent === p.payment_intent) && (!p.charge || o.charge === p.charge))));
  app.get('/v1/refunds/:id', api((_p, c) => R.getOf(s, 'refund', c.req.param('id')!)));

  app.get('/v1/balance', api(() => R.balance(s, cfg)));
  app.get('/v1/balance_transactions', api((p) => R.list(s, 'balance_transaction', p, '/v1/balance_transactions', (o) => !p.type || o.type === p.type)));

  app.get('/v1/events', api((p) => R.list(s, 'event', p, '/v1/events', (o) => !p.type || o.type === p.type || (String(p.type).endsWith('*') && String(o.type).startsWith(String(p.type).slice(0, -1))))));
  app.get('/v1/events/:id', api((_p, c) => R.getOf(s, 'event', c.req.param('id')!)));

  app.post('/v1/webhook_endpoints', api((p) => R.createWebhookEndpoint(s, p)));
  app.get('/v1/webhook_endpoints', api(async (p) => {
    const l = await R.list(s, 'webhook_endpoint', p, '/v1/webhook_endpoints');
    return { ...l, data: l.data.map(({ secret: _x, ...rest }) => rest) };
  }));
  app.get('/v1/webhook_endpoints/:id', api((_p, c) => R.getWebhookEndpoint(s, c.req.param('id')!)));
  app.post('/v1/webhook_endpoints/:id', api((p, c) => R.updateWebhookEndpoint(s, c.req.param('id')!, p)));
  app.delete('/v1/webhook_endpoints/:id', api((_p, c) => R.deleteWebhookEndpoint(s, c.req.param('id')!)));

  app.all('/v1/*', (c) => c.json({ error: { type: 'invalid_request_error', message: `Unrecognized request URL (${c.req.method}: ${c.req.path}). This test service implements the Stripe API methods listed by stripe_api_search.` } }, 404));

  // ---- pages guests open ----

  app.get('/pay/:link', async (c) => {
    const link = await store.get(c.req.param('link'));
    if (!link || link.object !== 'payment_link') return c.html(page('Link not found', '<p>This payment link doesn’t exist.</p>', cfg), 404);
    if (!link.active) return c.html(page('Link inactive', '<p>This payment link is no longer active.</p>', cfg), 410);
    const session = await R.createCheckoutSession(store, cfg, {}, link);
    return c.redirect(`/c/pay/${session.id}`, 303);
  });

  app.get('/c/pay/:id', async (c) => {
    const s = await store.get(c.req.param('id'));
    if (!s || s.object !== 'checkout.session') return c.html(page('Not found', '<p>This checkout page doesn’t exist.</p>', cfg), 404);
    return c.html(checkoutPage(s, cfg));
  });

  app.post('/c/pay/:id', async (c) => {
    const f = parse(await c.req.text());
    try {
      const r = await paySession(store, c.req.param('id'), { number: String(f.card_number ?? ''), exp: String(f.exp ?? ''), cvc: String(f.cvc ?? ''), name: String(f.name ?? ''), email: String(f.email ?? '') });
      if (r.ok && r.session.success_url) return c.redirect(String(r.session.success_url).replace('{CHECKOUT_SESSION_ID}', r.session.id), 303);
      const raw = await R.getSessionRaw(store, c.req.param('id'));
      return c.html(checkoutPage(raw, cfg, r.ok ? undefined : r.error.message), r.ok ? 200 : 402);
    } catch (e) {
      if (e instanceof StripeError) return c.html(page('Not found', `<p>${esc(e.message)}</p>`, cfg), e.status as 404);
      throw e;
    }
  });

  // The dashboard shows every payment: it needs the secret key (as the Basic auth user name, like Stripe's API).
  app.get('/', async (c) => {
    const h = c.req.header('authorization') ?? '';
    const user = h.startsWith('Basic ') ? Buffer.from(h.slice(6), 'base64').toString().split(':')[0] : '';
    if (!user || !safeEqual(user, cfg.secretKey)) return c.text('Sign in with the secret key as the user name.', 401, { 'www-authenticate': 'Basic realm="fake-stripe"' });
    return c.html(await dashboard(store, cfg));
  });
  return app;
}

/** Replaces ids named in `expand` with their objects (and `line_items` on sessions). */
async function expand(store: Store, body: unknown, fields: unknown): Promise<unknown> {
  const list = Array.isArray(fields) ? fields.map(String) : fields && typeof fields === 'object' ? Object.values(fields).map(String) : [];
  if (!list.length || !body || typeof body !== 'object') return body;
  const o = { ...(body as Obj) };
  for (const f of list) {
    if (f === 'line_items' && o.object === 'checkout.session') o.line_items = await R.sessionItems(store, o.id);
    else if (f === 'line_items' && o.object === 'payment_link') o.line_items = await R.paymentLinkItems(store, o.id);
    else if (typeof o[f] === 'string') {
      const x = await store.get(String(o[f]));
      if (x) o[f] = x.object === 'checkout.session' ? R.publicSession(x) : x;
    }
  }
  return o;
}

// ---- HTML ----

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
const money = (cents: unknown, currency: unknown) => {
  try {
    return (Number(cents) / 100).toLocaleString('en-US', { style: 'currency', currency: String(currency || 'usd').toUpperCase() });
  } catch {
    return `${(Number(cents) / 100).toFixed(2)} ${String(currency).toUpperCase()}`;
  }
};

function page(title: string, body: string, cfg: R.Config) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · ${esc(cfg.accountName)}</title>
<style>
:root{--ink:#1a1f36;--muted:#697386;--line:#e3e8ee;--accent:#635bff;--bg:#f6f9fc;--bad:#df1b41;--good:#0e9f6e}
*{box-sizing:border-box}body{margin:0;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:var(--ink);background:var(--bg)}
main{max-width:460px;margin:32px auto;padding:0 16px}.card{background:#fff;border:1px solid var(--line);border-radius:10px;padding:24px}
h1{font-size:20px;margin:0 0 4px}.muted{color:var(--muted)}.test{display:inline-block;background:#ffde92;color:#a3540b;font-size:12px;font-weight:600;padding:2px 8px;border-radius:4px}
table{width:100%;border-collapse:collapse;margin:16px 0}td{padding:6px 0;border-bottom:1px solid var(--line)}td:last-child{text-align:right}
label{display:block;font-size:13px;color:var(--muted);margin:12px 0 4px}input{width:100%;padding:10px;border:1px solid var(--line);border-radius:6px;font:inherit}
.row{display:flex;gap:12px}.row>div{flex:1}button{margin-top:18px;width:100%;padding:12px;border:0;border-radius:6px;background:var(--accent);color:#fff;font:600 16px inherit;cursor:pointer}
button:focus-visible,input:focus-visible{outline:3px solid #a5b4fc;outline-offset:1px}.error{color:var(--bad);margin-top:12px}.ok{color:var(--good);font-weight:600}
.hint{font-size:13px;color:var(--muted);margin-top:16px}code{background:var(--bg);padding:1px 4px;border-radius:3px}
.wide{max-width:960px}.wide td,.wide th{font-size:13px;text-align:left;padding:6px 8px;border-bottom:1px solid var(--line)}
</style></head><body><main>${body}</main></body></html>`;
}

function checkoutPage(s: Obj, cfg: R.Config, error?: string) {
  const items = (s.line_items_data as { description: string; quantity: number; amount_total: number }[]) ?? [];
  const lines = items.map((i) => `<tr><td>${esc(i.description)}${i.quantity > 1 ? ` × ${i.quantity}` : ''}</td><td>${money(i.amount_total, s.currency)}</td></tr>`).join('');
  const head = `<span class="test">Test mode</span><h1>${esc(cfg.accountName)}</h1><p class="muted">Pay ${money(s.amount_total, s.currency)}</p><table>${lines}<tr><td><strong>Total</strong></td><td><strong>${money(s.amount_total, s.currency)}</strong></td></tr></table>`;
  if (s.status === 'complete') return page('Paid', `<div class="card">${head}<p class="ok">Payment received. Thank you!</p></div>`, cfg);
  if (s.status === 'expired' || Number(s.expires_at) <= Math.floor(Date.now() / 1000)) return page('Expired', `<div class="card">${head}<p class="error">This payment link has expired. Please ask for a new one.</p></div>`, cfg);
  const cards = Object.entries(TEST_CARDS).map(([n, c]) => `<code>${n.replace(/(\d{4})(?=\d)/g, '$1 ')}</code> ${esc(c.label)}`).join('<br>');
  return page(
    'Checkout',
    `<div class="card">${head}
<form method="post">
<label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email">
<label for="name">Name on card</label><input id="name" name="name" autocomplete="cc-name">
<label for="card_number">Card number</label><input id="card_number" name="card_number" inputmode="numeric" autocomplete="cc-number" placeholder="4242 4242 4242 4242" required>
<div class="row"><div><label for="exp">Expiry (MM/YY)</label><input id="exp" name="exp" placeholder="12/30" autocomplete="cc-exp" required></div><div><label for="cvc">CVC</label><input id="cvc" name="cvc" inputmode="numeric" placeholder="123" autocomplete="cc-csc" required></div></div>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
<button type="submit">Pay ${money(s.amount_total, s.currency)}</button>
</form>
<p class="hint">Test cards (any future expiry, any CVC):<br>${cards}</p></div>`,
    cfg,
  );
}

async function dashboard(store: Store, cfg: R.Config) {
  const sessions = (await store.all('checkout.session')).slice(0, 50);
  const refunds = (await store.all('refund')).slice(0, 20);
  const rows = sessions
    .map((s) => `<tr><td>${new Date(s.created * 1000).toISOString().slice(0, 16).replace('T', ' ')}</td><td><code>${esc(s.id.slice(0, 20))}…</code></td><td>${money(s.amount_total, s.currency)}</td><td>${esc(s.status)} / ${esc(s.payment_status)}</td><td>${esc(Object.entries((s.metadata as Record<string, string>) ?? {}).map(([k, v]) => `${k}=${v}`).join(', '))}</td></tr>`)
    .join('');
  const rrows = refunds.map((r) => `<tr><td>${new Date(r.created * 1000).toISOString().slice(0, 16).replace('T', ' ')}</td><td>${money(r.amount, r.currency)}</td><td>${esc(r.reason ?? '')}</td><td><code>${esc(r.charge)}</code></td></tr>`).join('');
  return page(
    'Dashboard',
    `<div class="card wide"><span class="test">Test mode</span><h1>${esc(cfg.accountName)}: payments</h1><p class="muted">A local, Stripe-compatible test service. Nothing here is real money.</p>
<h2>Checkout sessions</h2><table><tr><th>Created (UTC)</th><th>Session</th><th>Amount</th><th>Status</th><th>Metadata</th></tr>${rows || '<tr><td colspan="5">None yet.</td></tr>'}</table>
<h2>Refunds</h2><table><tr><th>Created (UTC)</th><th>Amount</th><th>Reason</th><th>Charge</th></tr>${rrows || '<tr><td colspan="4">None yet.</td></tr>'}</table></div>`,
    cfg,
  ).replace('max-width:460px', 'max-width:960px');
}
