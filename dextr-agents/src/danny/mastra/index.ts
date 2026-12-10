import { Mastra } from '@mastra/core';
import { Agent } from '@mastra/core/agent';
import { createTool } from '@mastra/core/tools';
import { registerApiRoute } from '@mastra/core/server';
import { LibSQLStore } from '@mastra/libsql';
import { PinoLogger } from '@mastra/loggers';
import { secretMatches, serverAuth } from '../../auth.js';
import { listHotels, loadHotel, loadHotelOrThrow, rawAssistantId } from '../../hotelkit/load.js';
import { buildSystemPrompt } from '../../hotelkit/prompt.js';
import { credsFromEnv } from '../../pms/resnexus.js';
import { smsCredsFromEnv } from '../../sms.js';
import { openDb } from '../../store.js';
import { dannyDbUrl, dataUrl, hotelsDir } from '../../paths.js';
import { model, observability } from '../../platform.js';
import { dannyTools, enabledTools, runTool, type ToolCtx } from '../tools.js';
import { assistantRequestReply, buildAssistant, parseServerMessage, parseToolCalls, toVapiResult } from '../vapi.js';
import { purgeExpired, recordCall, summarizeCall, sweepUnsummarized } from '../calls.js';
import { callerSetup, NO_HISTORY, withTimeout, type CallerSetup } from '../personalize.js';
import { isBlocked, todayIn } from '../../hotelkit/rules.js';
import type { HotelBundle } from '../../hotelkit/schema.js';
import { VOICE_PROFILE } from '../voice-profile.js';
import { providerFromEnv } from '../../payments/provider.js';
import { handlePaymentEvent } from '../payment-events.js';

// Danny: guest-scope service. Reads hotel config from hotels/ on every request (so merged
// changes apply without a restart) and never calls DOSS.

async function toolCtx(slug: string, extra: Partial<ToolCtx> = {}): Promise<ToolCtx> {
  return {
    bundle: loadHotelOrThrow(hotelsDir(), slug),
    pms: credsFromEnv(),
    sms: smsCredsFromEnv(),
    db: await openDb(dannyDbUrl()),
    payments: providerFromEnv(),
    ...extra,
  };
}

/** Vapi webhooks carry our shared secret in x-vapi-secret. */
const authorized = (header: string | undefined) => secretMatches(header, process.env.VAPI_SERVER_SECRET, 'DANNY_ALLOW_UNAUTHENTICATED');

const vapiToolsRoute = registerApiRoute('/vapi/:hotel/tools', {
  method: 'POST',
  requiresAuth: false, // Vapi webhooks authenticate with x-vapi-secret
  handler: async (c) => {
    if (!authorized(c.req.header('x-vapi-secret'))) return c.json({ error: 'unauthorized' }, 401);
    const parsed = parseToolCalls(await c.req.json());
    if (!parsed) return c.json({ results: [] });
    let ctx: ToolCtx;
    try {
      ctx = await toolCtx(c.req.param('hotel'), { callId: parsed.callId, callerPhone: parsed.callerPhone, controlUrl: parsed.controlUrl });
    } catch (e) {
      // A broken config mustn't 500 mid-call: tell the model, so it can apologise and offer a call back.
      console.error(`[danny] tool call for ${c.req.param('hotel')} but config failed to load`, e);
      const error = 'The system is having trouble right now. Apologise, and ask the caller to call back a little later.';
      return c.json({ results: parsed.calls.map((call) => toVapiResult(call.id, { error })) });
    }
    const results = await Promise.all(parsed.calls.map(async (call) => toVapiResult(call.id, await runTool(ctx, call.name, call.args))));
    return c.json({ results });
  },
});

/** Caller context for pickup, capped so we always answer Vapi well inside its 7.5s limit. */
async function setupFor(b: HotelBundle, phone: string | undefined): Promise<CallerSetup> {
  const work = openDb(dannyDbUrl()).then((db) =>
    callerSetup(db, {
      hotel: b.hotel.slug,
      hotelName: b.hotel.name,
      agentName: b.hotel.voice.agent_name,
      timezone: b.hotel.timezone,
      today: todayIn(b.hotel.timezone),
      phone,
      personalization: b.hotel.personalization,
    }),
  );
  return withTimeout(
    work.catch((e) => {
      console.error('[danny] caller lookup failed', e);
      return { context: NO_HISTORY };
    }),
    2500,
    { context: NO_HISTORY },
  );
}

// Call lifecycle: assistant-request (inbound call, before pickup) and end-of-call-report.
// Phone numbers point their server URL here with no assistant attached; assistants send reports here.
const vapiEventsRoute = registerApiRoute('/vapi/:hotel/events', {
  method: 'POST',
  requiresAuth: false, // Vapi webhooks authenticate with x-vapi-secret
  handler: async (c) => {
    if (!authorized(c.req.header('x-vapi-secret'))) return c.json({ error: 'unauthorized' }, 401);
    const slug = c.req.param('hotel');
    const msg = parseServerMessage(await c.req.json());

    if (msg?.type === 'assistant-request') {
      // Must answer inside Vapi's 7.5s or the call drops: nothing here may throw.
      try {
        const loaded = loadHotel(hotelsDir(), slug);
        if (!loaded.ok) {
          // A broken config change shouldn't take the phones down: answer unpersonalised if we can.
          console.error(`[danny] assistant-request for ${slug}: invalid config`, loaded.errors);
          const fallbackId = rawAssistantId(hotelsDir(), slug);
          return c.json(fallbackId ? assistantRequestReply({ assistantId: fallbackId, blocked: false, callerContext: NO_HISTORY }) : { error: LINE_TROUBLE });
        }
        const b = loaded.bundle;
        const assistantId = b.hotel.vapi.assistant_id;
        if (!assistantId) {
          console.error(`[danny] assistant-request for ${slug} but hotel.yaml has no vapi.assistant_id`);
          return c.json({ error: LINE_TROUBLE });
        }
        const blocked = isBlocked(b.rules, msg.callerPhone);
        const setup = blocked ? { context: NO_HISTORY } : await setupFor(b, msg.callerPhone);
        return c.json(assistantRequestReply({ assistantId, blocked, callerContext: setup.context, callerName: setup.name, firstMessage: setup.firstMessage }));
      } catch (e) {
        console.error(`[danny] assistant-request for ${slug} failed`, e);
        const fallbackId = rawAssistantId(hotelsDir(), slug);
        return c.json(fallbackId ? assistantRequestReply({ assistantId: fallbackId, blocked: false, callerContext: NO_HISTORY }) : { error: LINE_TROUBLE });
      }
    }

    if (msg?.type === 'end-of-call-report') {
      // Store before answering: if this fails we return 500 and Vapi's backoffPlan retries.
      // The LLM summary runs after we answer; sweepUnsummarized picks up any that fail.
      const db = await openDb(dannyDbUrl());
      await recordCall(db, slug, msg.report);
      void summarizeCall(db, msg.report.callId, msg.report.transcript).catch((e) =>
        console.error(`[danny] summary failed for ${msg.report.callId}; the sweep will retry`, e),
      );
      return c.json({ received: true });
    }
    return c.json({ received: true });
  },
});

const LINE_TROUBLE = 'Sorry, our phone line is having trouble right now. Please call back in a few minutes.';

// The payment provider's webhook (Stripe-compatible): payments paid, links expired, refunds. The signature is
// checked against STRIPE_WEBHOOK_SECRET; anything unsigned or forged is refused.
const paymentsWebhookRoute = registerApiRoute('/payments/webhook', {
  method: 'POST',
  requiresAuth: false, // authenticated by the Stripe-Signature header
  handler: async (c) => {
    const provider = providerFromEnv();
    if (!provider) return c.json({ error: 'payments not configured' }, 503);
    const raw = await c.req.text();
    let event;
    try {
      event = provider.verifyEvent(raw, c.req.header('stripe-signature') ?? '');
    } catch {
      return c.json({ error: 'bad signature' }, 400);
    }
    const db = await openDb(dannyDbUrl());
    // An error here returns 500 so the provider retries; every step is safe to replay.
    const outcome = await handlePaymentEvent({ db, bundle: (slug) => loadHotelOrThrow(hotelsDir(), slug), pms: credsFromEnv(), sms: smsCredsFromEnv() }, event);
    return c.json({ received: true, outcome });
  },
});

// Local test provider only: its checkout pages, served through Danny's public URL so a guest's phone can open
// them (STRIPE_CHECKOUT_PROXY = where fake-stripe runs). Real Stripe hosts its own pages; leave this unset.
const proxyCheckout = (path: string, method: 'GET' | 'POST') =>
  registerApiRoute(path, {
    method,
    requiresAuth: false,
    handler: async (c) => {
      const origin = process.env.STRIPE_CHECKOUT_PROXY;
      const id = c.req.param('id') ?? '';
      // Only a checkout or payment-link id: nothing else on the provider can be reached through Danny.
      if (!origin || !/^(cs_test_|cs_|plink_)[A-Za-z0-9_]+$/.test(id)) return c.text('Not found', 404);
      const url = new URL(`${path.split('/:id')[0]}/${id}`, origin);
      const res = await fetch(url, { method, headers: { 'content-type': c.req.header('content-type') ?? 'text/plain' }, body: method === 'POST' ? await c.req.text() : undefined, redirect: 'manual' });
      const headers: Record<string, string> = { 'content-type': res.headers.get('content-type') ?? 'text/html' };
      const location = res.headers.get('location');
      if (location) headers.location = location;
      return new Response(res.body, { status: res.status, headers });
    },
  });

/** Background upkeep: retry unsummarised calls and enforce each hotel's retention window. */
async function upkeep() {
  const db = await openDb(dannyDbUrl());
  await sweepUnsummarized(db);
  for (const slug of listHotels(hotelsDir())) {
    const r = loadHotel(hotelsDir(), slug);
    if (r.ok) await purgeExpired(db, slug, r.bundle.hotel.personalization.retention_days);
  }
}
const runUpkeep = () => void upkeep().catch((e) => console.error('[danny] upkeep failed', e));
setTimeout(runUpkeep, 5_000).unref();
setInterval(runUpkeep, 5 * 60_000).unref();

// Debug: the exact assistant Danny would run with for a hotel.
const assistantPreviewRoute = registerApiRoute('/hotels/:hotel/assistant', {
  method: 'GET',
  handler: async (c) => {
    const r = loadHotel(hotelsDir(), c.req.param('hotel'));
    if (!r.ok) return c.json({ errors: r.errors }, 400);
    return c.json(buildAssistant(r.bundle, { publicBaseUrl: process.env.PUBLIC_BASE_URL ?? 'http://localhost:4111' }));
  },
});

// Studio-only: chat with Danny in text, using the same prompt and tools as the phone agent.
const studioHotel = () => process.env.DANNY_STUDIO_HOTEL ?? 'resnexus-19175';
const studioCaller = () => process.env.DANNY_STUDIO_CALLER ?? '+15555550100';
// Built per request from the studio hotel's tools.yaml (voice channel), with its description overrides.
const studioTools = () => {
  const b = loadHotelOrThrow(hotelsDir(), studioHotel());
  return Object.fromEntries(
    enabledTools(b, 'voice').map((name) => [
      name,
      createTool({
        id: name,
        description: b.tools[name]?.description ?? dannyTools[name].description,
        inputSchema: dannyTools[name].schema,
        execute: async (input) => {
          const out = await runTool(await toolCtx(studioHotel(), { callId: 'studio', callerPhone: studioCaller() }), name, input);
          return out.error !== undefined ? { error: out.error } : out.result;
        },
      }),
    ]),
  );
};

const studioModel = model(() => {
  const m = loadHotelOrThrow(hotelsDir(), studioHotel()).hotel.vapi.model ?? VOICE_PROFILE.model;
  return `${m.provider}/${m.model}`;
});

const dannyText = new Agent({
  id: 'danny-text',
  name: 'Danny (text test)',
  description: 'Text version of the Danny phone agent for testing in Studio. Hotel set by DANNY_STUDIO_HOTEL.',
  // Vapi fills its Liquid variables (date, caller number, caller context) on calls; in Studio we
  // fill them ourselves, personalised for DANNY_STUDIO_CALLER (default +15555550100).
  instructions: async () => {
    const b = loadHotelOrThrow(hotelsDir(), studioHotel());
    const phone = studioCaller();
    const setup = await setupFor(b, phone);
    const today = new Intl.DateTimeFormat('en-US', { timeZone: b.hotel.timezone, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(new Date());
    // Replacer functions, so "$" in the context isn't read as a replacement pattern.
    return buildSystemPrompt(b)
      .replace(/\{\{\s*"now"[^}]*\}\}/g, () => today)
      .replace(/\{\{\s*caller_context[^}]*\}\}/g, () => setup.context)
      .replaceAll('{{customer.number}}', () => phone);
  },
  model: studioModel,
  tools: studioTools,
  defaultOptions: { maxSteps: 10 },
});

export const mastra = new Mastra({
  agents: { dannyText },
  storage: new LibSQLStore({ id: 'danny-mastra', url: dataUrl('danny-mastra.db') }),
  logger: new PinoLogger({ name: 'danny', level: 'info' }),
  observability: observability('danny'),
  server: {
    // Studio and Mastra's built-in API (/api/*) need DANNY_API_KEY: Danny is reachable from the internet via the tunnel.
    auth: serverAuth('danny', process.env.DANNY_API_KEY, 'DANNY_ALLOW_UNAUTHENTICATED'),
    port: Number(process.env.DANNY_PORT ?? 4111),
    apiRoutes: [vapiToolsRoute, vapiEventsRoute, assistantPreviewRoute, paymentsWebhookRoute, proxyCheckout('/c/pay/:id', 'GET'), proxyCheckout('/c/pay/:id', 'POST'), proxyCheckout('/pay/:id', 'GET')],
  },
});
