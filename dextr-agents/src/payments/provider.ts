import Stripe from 'stripe';

// Dextr's payment provider: anything Stripe-compatible, through the official SDK. Today that's the local
// fake-stripe service (STRIPE_API_BASE points at it); real Stripe later by changing the key and dropping the base.
// Amounts here are dollars; the provider works in cents.

export type CheckoutItem = { name: string; amount: number; quantity?: number };
export type Checkout = { id: string; url: string; expires_at: string };
export type CheckoutState = { status: 'open' | 'complete' | 'expired'; paid: boolean; paymentIntent?: string; error?: { code: string; message: string } };

export type PaymentProvider = {
  createCheckout(c: { items: CheckoutItem[]; expiresInMinutes: number; metadata: Record<string, string>; reference?: string; idempotencyKey?: string }): Promise<Checkout>;
  checkoutState(id: string): Promise<CheckoutState>;
  expireCheckout(id: string): Promise<void>;
  /** Verifies a webhook's signature and returns the event; throws if it isn't genuine. */
  verifyEvent(rawBody: string, signature: string): Stripe.Event;
};

const cents = (dollars: number) => Math.round(dollars * 100);

export function stripeClient(key: string, base?: string): Stripe {
  const u = base ? new URL(base) : null;
  return new Stripe(key, {
    httpClient: Stripe.createFetchHttpClient(), // uses fetch (and so tests can stand in for it)
    maxNetworkRetries: 2,
    timeout: 20_000,
    telemetry: false,
    ...(u ? { host: u.hostname, port: Number(u.port || (u.protocol === 'https:' ? 443 : 80)), protocol: u.protocol.replace(':', '') as 'http' | 'https' } : {}),
  });
}

/** The provider from the environment, or null when payments aren't set up (Danny then can't send links). */
export function providerFromEnv(env = process.env): PaymentProvider | null {
  const { STRIPE_API_KEY: key, STRIPE_API_BASE: base, STRIPE_WEBHOOK_SECRET: secret } = env;
  if (!key) return null;
  const stripe = stripeClient(key, base);
  return {
    async createCheckout(c) {
      const s = await stripe.checkout.sessions.create(
        {
          mode: 'payment',
          line_items: c.items.map((i) => ({ quantity: i.quantity ?? 1, price_data: { currency: 'usd', unit_amount: cents(i.amount), product_data: { name: i.name } } })),
          expires_at: Math.floor(Date.now() / 1000) + c.expiresInMinutes * 60,
          metadata: c.metadata,
          client_reference_id: c.reference,
          payment_intent_data: { metadata: c.metadata },
        },
        c.idempotencyKey ? { idempotencyKey: c.idempotencyKey } : undefined,
      );
      return { id: s.id, url: String(s.url), expires_at: new Date(s.expires_at * 1000).toISOString() };
    },
    async checkoutState(id) {
      const s = await stripe.checkout.sessions.retrieve(id, { expand: ['payment_intent'] });
      const pi = s.payment_intent && typeof s.payment_intent === 'object' ? s.payment_intent : null;
      const err = pi?.last_payment_error;
      return { status: (s.status ?? 'open') as CheckoutState['status'], paid: s.payment_status === 'paid', paymentIntent: pi?.id ?? (typeof s.payment_intent === 'string' ? s.payment_intent : undefined), error: err && s.payment_status !== 'paid' ? { code: String(err.code ?? 'card_error'), message: String(err.message ?? 'The card was declined.') } : undefined };
    },
    async expireCheckout(id) {
      await stripe.checkout.sessions.expire(id).catch(() => undefined); // already paid or expired: nothing to do
    },
    verifyEvent(rawBody, signature) {
      if (!secret) throw new Error('STRIPE_WEBHOOK_SECRET is not set');
      return stripe.webhooks.constructEvent(rawBody, signature, secret);
    },
  };
}
