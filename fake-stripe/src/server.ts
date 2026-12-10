import { serve } from '@hono/node-server';
import { createApp, type AppConfig } from './app.js';
import { openStore } from './core.js';
import { flushWebhooks } from './events.js';
import { expireDue } from './resources.js';

// Starts the fake Stripe: `pnpm start`. Settings come from the environment (see README).

export function configFromEnv(): AppConfig & { port: number } {
  const port = Number(process.env.PORT ?? 4120);
  return {
    port,
    secretKey: process.env.FAKE_STRIPE_SECRET_KEY || 'sk_test_fake_local_only',
    publicUrl: (process.env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/$/, ''),
    accountName: process.env.FAKE_STRIPE_ACCOUNT_NAME ?? 'Test Business',
    accountEmail: process.env.FAKE_STRIPE_ACCOUNT_EMAIL ?? 'payments@example.test',
    currency: process.env.FAKE_STRIPE_CURRENCY ?? 'usd',
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const cfg = configFromEnv();
  const store = await openStore();
  const app = createApp(store, cfg);
  const timer = setInterval(() => void expireDue(store).catch((e) => console.error('[fake-stripe] expiry', e)), 10_000);
  const server = serve({ fetch: app.fetch, port: cfg.port, hostname: process.env.HOST ?? '127.0.0.1' }, (info) =>
    console.log(`fake-stripe on http://${info.address}:${info.port} (checkout links use ${cfg.publicUrl})`),
  );
  const stop = async () => {
    clearInterval(timer);
    server.close();
    await flushWebhooks();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
