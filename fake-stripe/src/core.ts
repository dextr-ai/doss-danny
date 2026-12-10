import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createClient, type Client } from '@libsql/client';

// Storage, ids and errors shared by the API, the checkout pages and the MCP server.

/** An object as Stripe returns it: an id, a type in `object`, and whatever fields that type has. */
export type Obj = { id: string; object: string; created: number; [k: string]: unknown };

export class StripeError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly type: 'invalid_request_error' | 'card_error' | 'api_error' | 'idempotency_error' = 'invalid_request_error',
    readonly code?: string,
    readonly param?: string,
  ) {
    super(message);
  }
  get body() {
    return { error: { type: this.type, message: this.message, ...(this.code ? { code: this.code } : {}), ...(this.param ? { param: this.param } : {}) } };
  }
}

export const missing = (type: string, id: string) => new StripeError(404, `No such ${type}: '${id}'`, 'invalid_request_error', 'resource_missing', 'id');
export const badParam = (param: string, message: string) => new StripeError(400, message, 'invalid_request_error', 'parameter_invalid', param);
export const required = (param: string) => new StripeError(400, `Missing required param: ${param}.`, 'invalid_request_error', 'parameter_missing', param);

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
/** A Stripe-looking id: prefix_ plus 24 random characters. */
export function newId(prefix: string): string {
  const bytes = randomBytes(24);
  return `${prefix}_${[...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join('')}`;
}

export const now = () => Math.floor(Date.now() / 1000);

const locks = new Map<string, Promise<unknown>>();
/**
 * Runs `f` with no other call for the same key in between (one Node process, so an in-process lock is enough):
 * a checkout can't be paid twice, a charge can't be over-refunded, an idempotency key can't run twice at once.
 */
export async function withLock<T>(key: string, f: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve();
  const run = prev.then(f, f);
  const settled = run.catch(() => undefined);
  locks.set(key, settled);
  try {
    return await run;
  } finally {
    if (locks.get(key) === settled) locks.delete(key);
  }
}

/** All objects live in one table as JSON (the data is small; filtering happens in code). */
export type Store = {
  db: Client;
  put(o: Obj): Promise<Obj>;
  get(id: string): Promise<Obj | null>;
  all(type: string): Promise<Obj[]>;
  idempotent(key: string, request: string, make: () => Promise<{ status: number; body: unknown }>): Promise<{ status: number; body: unknown }>;
};

export async function openStore(url = process.env.FAKE_STRIPE_DB ?? 'file:data/fake-stripe.db'): Promise<Store> {
  if (url.startsWith('file:') && url !== 'file::memory:') mkdirSync(dirname(url.slice(5)), { recursive: true });
  const db = createClient({ url });
  await db.batch(
    [
      'CREATE TABLE IF NOT EXISTS objects (id TEXT PRIMARY KEY, type TEXT NOT NULL, created INTEGER NOT NULL, data TEXT NOT NULL)',
      'CREATE INDEX IF NOT EXISTS objects_by_type ON objects (type, created)',
      'CREATE TABLE IF NOT EXISTS idempotency (key TEXT PRIMARY KEY, request TEXT NOT NULL DEFAULT \'\', status INTEGER NOT NULL, body TEXT NOT NULL)',
    ],
    'write',
  );
  // Databases made before idempotency checked the request: add the column (fails harmlessly once it exists).
  await db.execute(`ALTER TABLE idempotency ADD COLUMN request TEXT NOT NULL DEFAULT ''`).catch(() => undefined);
  return {
    db,
    async put(o) {
      await db.execute({ sql: 'INSERT INTO objects (id, type, created, data) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET data = excluded.data', args: [o.id, o.object, o.created, JSON.stringify(o)] });
      return o;
    },
    async get(id) {
      const r = await db.execute({ sql: 'SELECT data FROM objects WHERE id = ?', args: [id] });
      return r.rows[0] ? (JSON.parse(String(r.rows[0].data)) as Obj) : null;
    },
    async all(type) {
      // Newest first, like Stripe's lists; rowid breaks ties within the same second.
      const r = await db.execute({ sql: 'SELECT data FROM objects WHERE type = ? ORDER BY created DESC, rowid DESC', args: [type] });
      return r.rows.map((x) => JSON.parse(String(x.data)) as Obj);
    },
    // Like Stripe: the same key with the same request replays the first response; with different parameters it's an
    // error. Requests that failed validation (4xx other than 402) aren't remembered, so a corrected retry can run.
    async idempotent(key, request, make) {
      return withLock(`idem:${key}`, async () => {
        const hit = await db.execute({ sql: 'SELECT request, status, body FROM idempotency WHERE key = ?', args: [key] });
        if (hit.rows[0]) {
          if (String(hit.rows[0].request) !== request) {
            return { status: 400, body: new StripeError(400, `Keys for idempotent requests can only be used with the same parameters they were first used with. Try using a key other than '${key.split(':').pop()}' if you meant to execute a different request.`, 'idempotency_error').body };
          }
          return { status: Number(hit.rows[0].status), body: JSON.parse(String(hit.rows[0].body)) };
        }
        const out = await make();
        if (out.status < 400 || out.status === 402 || out.status >= 500) {
          await db.execute({ sql: 'INSERT OR IGNORE INTO idempotency (key, request, status, body) VALUES (?,?,?,?)', args: [key, request, out.status, JSON.stringify(out.body)] });
        }
        return out;
      });
    },
  };
}

// ---- parameters (Stripe sends form-encoded nested params; everything arrives as strings) ----

export type Params = Record<string, unknown>;

export const str = (p: Params, k: string): string | undefined => (typeof p[k] === 'string' && p[k] !== '' ? (p[k] as string) : undefined);
export function int(p: Params, k: string): number | undefined {
  const v = p[k];
  if (v === undefined || v === '') return undefined;
  const n = Number(v);
  if (!Number.isInteger(n)) throw badParam(k, `Invalid integer: ${String(v)}`);
  return n;
}
export function bool(p: Params, k: string): boolean | undefined {
  const v = p[k];
  if (v === undefined || v === '') return undefined;
  if (v === true || v === 'true') return true;
  if (v === false || v === 'false') return false;
  throw badParam(k, `Invalid boolean: ${String(v)}`);
}
/** qs turns `a[0]=x&a[1]=y` into an array, but `a[5]=x` into an object: accept both. */
export function arr(p: Params, k: string): Params[] {
  const v = p[k];
  if (v === undefined || v === '') return [];
  if (Array.isArray(v)) return v as Params[];
  if (typeof v === 'object') return Object.values(v as Record<string, Params>);
  throw badParam(k, `Invalid array: ${k}`);
}
export const strings = (p: Params, k: string): string[] => arr(p, k).map(String);

/** Stripe metadata: string values; setting a key to "" removes it. */
export function mergeMetadata(current: Record<string, string> | undefined, update: unknown): Record<string, string> {
  if (update === undefined) return current ?? {};
  if (update === '') return {};
  if (typeof update !== 'object' || update === null) throw badParam('metadata', 'Invalid metadata');
  const out = { ...(current ?? {}) };
  for (const [k, v] of Object.entries(update as Record<string, unknown>)) {
    if (v === '' || v === null) delete out[k];
    else out[k] = String(v);
  }
  if (Object.keys(out).length > 50) throw badParam('metadata', 'Metadata can have at most 50 keys.');
  return out;
}
