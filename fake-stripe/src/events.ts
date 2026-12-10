import { createHmac } from 'node:crypto';
import { newId, now, type Obj, type Store } from './core.js';

// Events and webhooks, the way Stripe does them: every change records an event; endpoints subscribed to its
// type get a POST with a `Stripe-Signature: t=<time>,v1=<HMAC-SHA256 of "t.payload">` header, retried on failure.

export const API_VERSION = '2026-11-17.clover';
const RETRY_SECONDS = [0, 2, 10, 30];
const pending = new Set<Promise<void>>();

/** Stripe's signature header for a payload (so `stripe.webhooks.constructEvent` accepts it). */
export function signature(payload: string, secret: string, t = now()): string {
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${payload}`).digest('hex')}`;
}

/** Records an event for `object` and starts delivering it to the webhook endpoints that want it. */
export async function emit(store: Store, type: string, object: unknown): Promise<Obj> {
  const endpoints = (await store.all('webhook_endpoint')).filter((w) => w.status === 'enabled' && (w.enabled_events as string[]).some((e) => e === '*' || e === type));
  const event: Obj = {
    id: newId('evt'),
    object: 'event',
    created: now(),
    api_version: API_VERSION,
    livemode: false,
    type,
    data: { object },
    pending_webhooks: endpoints.length,
    request: { id: null, idempotency_key: null },
  };
  await store.put(event);
  for (const w of endpoints) {
    const p = deliver(store, event, w).finally(() => pending.delete(p));
    pending.add(p);
  }
  return event;
}

async function deliver(store: Store, event: Obj, endpoint: Obj) {
  const payload = JSON.stringify(event, null, 2);
  for (const wait of RETRY_SECONDS) {
    if (wait) await new Promise((r) => setTimeout(r, wait * 1000));
    const ok = await fetch(String(endpoint.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8', 'stripe-signature': signature(payload, String(endpoint.secret)), 'user-agent': 'Stripe/1.0 (+https://stripe.com/docs/webhooks)' },
      body: payload,
      signal: AbortSignal.timeout(10_000),
    }).then(
      (r) => r.ok,
      () => false,
    );
    if (ok) {
      const e = await store.get(event.id);
      if (e) await store.put({ ...e, pending_webhooks: Math.max(0, Number(e.pending_webhooks) - 1) });
      return;
    }
  }
  console.error(`[fake-stripe] webhook ${event.type} to ${endpoint.url} failed after ${RETRY_SECONDS.length} attempts`);
}

/** Waits for every webhook delivery in flight (tests, and a clean shutdown). */
export async function flushWebhooks() {
  while (pending.size) await Promise.all([...pending]);
}
