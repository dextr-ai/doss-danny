import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import qs from 'qs';
import { z } from 'zod';
import { findMethod, searchMethods, type Method } from './registry.js';

// MCP server with the same tool names as Stripe's own MCP server (stripe_api_search / _details / _read /
// _write, get_stripe_account_info, get_balance_summary, search_stripe_documentation). It calls this service's
// REST API with the secret key, exactly as Stripe's MCP calls Stripe. Run: `pnpm mcp` (stdio).

export type ApiClient = { url: string; key: string };
export const clientFromEnv = (): ApiClient => ({ url: (process.env.FAKE_STRIPE_URL ?? 'http://127.0.0.1:4120').replace(/\/$/, ''), key: process.env.FAKE_STRIPE_SECRET_KEY || 'sk_test_fake_local_only' });

async function call(api: ApiClient, m: Method, params: Record<string, unknown> = {}) {
  const rest = { ...params };
  const path = m.path.replace(/\{(\w+)\}/g, (_x, k: string) => {
    const v = rest[k];
    delete rest[k];
    if (v === undefined || v === '') throw new Error(`${m.id} needs "${k}".`);
    return encodeURIComponent(String(v));
  });
  const encoded = qs.stringify(rest, { arrayFormat: 'indices' });
  const res = await fetch(`${api.url}${path}${m.http === 'POST' || !encoded ? '' : `?${encoded}`}`, {
    method: m.http,
    headers: { authorization: `Bearer ${api.key}`, ...(m.http === 'POST' ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
    body: m.http === 'POST' ? encoded : undefined,
  });
  const body = await res.json();
  return res.ok ? body : { error: (body as { error?: unknown }).error ?? body, status: res.status };
}

export const DOCS_DIR = join(import.meta.dirname, '..', 'docs');

/** Paragraphs of this service's docs that best match a question. */
export function searchDocs(question: string, limit = 5) {
  const words = question.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
  const chunks = readdirSync(DOCS_DIR)
    .filter((f) => f.endsWith('.md'))
    .flatMap((f) => readFileSync(join(DOCS_DIR, f), 'utf8').split(/\n(?=#)/).map((text) => ({ file: f, text: text.trim() })));
  return chunks
    .map((c) => ({ ...c, score: words.reduce((s, w) => s + (c.text.toLowerCase().includes(w) ? 1 : 0), 0) }))
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ file, text }) => ({ source: file, text: text.slice(0, 1500) }));
}

const READ = { readOnlyHint: true, openWorldHint: false } as const;
const WRITE = { readOnlyHint: false, destructiveHint: true, openWorldHint: false } as const;
const params = z.record(z.string(), z.unknown()).optional().describe('The method’s parameters, e.g. {"id": "cs_test_..."} or {"limit": 5}. Path parameters like {id} go here too.');

/** The tools, as plain handlers (the MCP server below registers them; tests call them directly). */
export function tools(api: ApiClient) {
  return {
    stripe_api_search: {
      description: 'Search the API methods this service supports by keyword (e.g. "refund", "checkout session", "payment link"). Returns method ids to use with stripe_api_details / _read / _write.',
      input: { query: z.string() },
      annotations: READ,
      run: async ({ query }: { query: string }) => searchMethods(query).slice(0, 10).map((m) => ({ method: m.id, http: m.http, path: m.path, summary: m.summary })),
    },
    stripe_api_details: {
      description: 'Parameters for one API method (by id like "checkout.sessions.create" or "POST /v1/checkout/sessions").',
      input: { method: z.string() },
      annotations: READ,
      run: async ({ method }: { method: string }) => findMethod(method) ?? { error: `Unknown method "${method}". Use stripe_api_search.` },
    },
    stripe_api_read: {
      description: 'Read data with any GET method (retrieve or list): customers, payments, checkout sessions, refunds, balance, events… Amounts are in cents.',
      input: { method: z.string().describe('Method id, e.g. "checkout.sessions.list"'), params },
      annotations: READ,
      run: async ({ method, params: p }: { method: string; params?: Record<string, unknown> }) => {
        const m = findMethod(method);
        if (!m) return { error: `Unknown method "${method}". Use stripe_api_search.` };
        if (m.http !== 'GET') return { error: `${m.id} changes data: use stripe_api_write.` };
        return call(api, m, p);
      },
    },
    stripe_api_write: {
      description: 'Create, update or delete with any POST/DELETE method: refunds, payment links, checkout sessions, customers, webhook endpoints… Moves money or changes records, so confirm with a person first. Amounts are in cents.',
      input: { method: z.string().describe('Method id, e.g. "refunds.create"'), params },
      annotations: WRITE,
      run: async ({ method, params: p }: { method: string; params?: Record<string, unknown> }) => {
        const m = findMethod(method);
        if (!m) return { error: `Unknown method "${method}". Use stripe_api_search.` };
        if (m.http === 'GET') return { error: `${m.id} only reads: use stripe_api_read.` };
        return call(api, m, p);
      },
    },
    get_stripe_account_info: {
      description: 'The account: business name, email, default currency.',
      input: {},
      annotations: READ,
      run: async () => call(api, findMethod('account.retrieve')!),
    },
    get_balance_summary: {
      description: 'Balance now, plus money in and out over the last N days (charges, refunds, fees).',
      input: { days: z.number().int().min(1).max(365).default(30) },
      annotations: READ,
      run: async ({ days }: { days: number }) => {
        const since = Math.floor(Date.now() / 1000) - days * 86400;
        const balance = await call(api, findMethod('balance.retrieve')!);
        const txns = (await call(api, findMethod('balance_transactions.list')!, { limit: 100, created: { gte: since } })) as { data?: { type: string; amount: number; fee: number }[] };
        const sum = (type: string, f: 'amount' | 'fee') => (txns.data ?? []).filter((t) => t.type === type).reduce((s, t) => s + t[f], 0);
        return {
          balance,
          last_days: days,
          charges: { count: (txns.data ?? []).filter((t) => t.type === 'charge').length, amount: sum('charge', 'amount'), fees: sum('charge', 'fee') },
          refunds: { count: (txns.data ?? []).filter((t) => t.type === 'refund').length, amount: -sum('refund', 'amount') },
          note: 'Amounts in cents. Covers the most recent 100 movements.',
        };
      },
    },
    search_stripe_documentation: {
      description: 'Search this payment service’s documentation (concepts, checkout, webhooks, test cards, refunds, differences from Stripe).',
      input: { question: z.string() },
      annotations: READ,
      run: async ({ question }: { question: string }) => {
        const hits = searchDocs(question);
        return hits.length ? hits : { results: [], note: 'Nothing matched; try other words.' };
      },
    },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const server = new McpServer({ name: 'fake-stripe', version: '0.1.0' });
  for (const [name, t] of Object.entries(tools(clientFromEnv()))) {
    server.registerTool(name, { description: t.description, inputSchema: t.input, annotations: t.annotations }, async (args: unknown) => {
      try {
        const out = await (t.run as (a: unknown) => Promise<unknown>)(args ?? {});
        return { content: [{ type: 'text' as const, text: JSON.stringify(out, null, 1) }] };
      } catch (e) {
        return { content: [{ type: 'text' as const, text: `Error: ${(e as Error).message}` }], isError: true };
      }
    });
  }
  await server.connect(new StdioServerTransport());
}
