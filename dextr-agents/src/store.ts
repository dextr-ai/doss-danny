import { createClient, type Client } from '@libsql/client';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { phoneKey } from './phone.js';

// Operational data (messages, bookings, tickets) in LibSQL, the same engine Mastra's storage uses.
// Each service gets its own file; swap the URL for Turso/Postgres-backed storage later.

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS messages (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     hotel TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
     call_id TEXT, guest_name TEXT, phone TEXT, reason TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'open',
     phone_key TEXT)          -- phoneKey(caller ID); phone is the callback number the guest gave`,
  `CREATE TABLE IF NOT EXISTS bookings (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     hotel TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
     call_id TEXT, external_id TEXT NOT NULL, pms_reservation_id TEXT,
     guest_name TEXT, phone TEXT, details TEXT NOT NULL,
     phone_key TEXT,          -- phoneKey(caller ID of the call that booked); phone is the number the guest gave
     total_amount REAL)       -- stay total incl. taxes, fees and pet fee, as quoted at booking`,
  `CREATE TABLE IF NOT EXISTS calls (
     id TEXT PRIMARY KEY,                -- Vapi call id
     hotel TEXT NOT NULL, phone TEXT,
     started_at TEXT, ended_at TEXT, ended_reason TEXT, duration_s REAL,
     transcript TEXT,
     summary TEXT, intent TEXT, outcome TEXT, no_booking_reason TEXT, guest_name TEXT, -- filled by the post-call summary
     summarized_at TEXT,      -- NULL = not done, 'pending:<iso>' = claimed, else when it finished
     summary_attempts INTEGER NOT NULL DEFAULT 0,
     phone_key TEXT,          -- phoneKey(caller ID); NULL for withheld numbers
     cost REAL,               -- Vapi cost in USD
     created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  // ---- Dextr PMS: what ResNexus can't hold (see pms/<provider>/capabilities.yaml) ----
  `CREATE TABLE IF NOT EXISTS pms_orders (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     hotel TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
     item_id TEXT NOT NULL, item_name TEXT NOT NULL, kind TEXT NOT NULL,
     quantity INTEGER NOT NULL, unit_price REAL NOT NULL, total REAL NOT NULL,
     status TEXT NOT NULL DEFAULT 'requested', -- requested | confirmed | cancelled
     guest_name TEXT, phone TEXT, phone_key TEXT, call_id TEXT,
     confirmation TEXT, for_date TEXT, notes TEXT)`,
  `CREATE INDEX IF NOT EXISTS pms_orders_by_item ON pms_orders (hotel, item_id, status)`,
  `CREATE TABLE IF NOT EXISTS pms_charges (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     hotel TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
     external_id TEXT NOT NULL, confirmation TEXT,
     type TEXT NOT NULL,          -- pet_fee | stay_discount
     amount REAL NOT NULL,        -- negative for discounts
     status TEXT NOT NULL DEFAULT 'to_collect', -- to_collect | collected | waived | replaced (by a recalculation after a change)
     notes TEXT)`,
  // Jobs for the hotel team: things ResNexus can't take by API (pet fees, discounts, extras, gift cards, unpaid deposits).
  `CREATE TABLE IF NOT EXISTS pms_tasks (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     hotel TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
     type TEXT NOT NULL,             -- pet_fee | stay_discount | add_on | gift_card | unpaid_deposit
     status TEXT NOT NULL DEFAULT 'open', -- open | done | cancelled
     title TEXT NOT NULL,
     external_id TEXT, confirmation TEXT, order_id INTEGER, payment_id TEXT,
     amount REAL, details TEXT NOT NULL DEFAULT '{}',
     done_at TEXT, done_by TEXT, note TEXT)`,
  `CREATE INDEX IF NOT EXISTS pms_tasks_open ON pms_tasks (hotel, status)`,
  // Payment links (one per checkout) and what happened to them.
  `CREATE TABLE IF NOT EXISTS pms_payments (
     id TEXT PRIMARY KEY,             -- the provider's checkout session id
     hotel TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
     kind TEXT NOT NULL,              -- booking | extra | gift_card
     status TEXT NOT NULL DEFAULT 'open', -- open | paid | expired | refunded | partially_refunded
     amount REAL NOT NULL, currency TEXT NOT NULL DEFAULT 'usd', what TEXT NOT NULL,
     url TEXT, expires_at TEXT, phone TEXT, phone_key TEXT, guest_name TEXT, call_id TEXT,
     external_ids TEXT NOT NULL DEFAULT '[]', confirmation TEXT, order_id INTEGER, replaces TEXT, items TEXT NOT NULL DEFAULT '[]',
     payment_intent TEXT, last_error TEXT, refunded REAL NOT NULL DEFAULT 0, paid_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS tickets (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
     hotel TEXT, requester TEXT, summary TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'open', -- open | resolved | unresolved | escalated
     branch TEXT, pr_url TEXT, notes TEXT NOT NULL DEFAULT '[]')`,
];

// Columns added after a table first shipped. ALTER fails harmlessly when the column exists.
const ADDED_COLUMNS = [
  'ALTER TABLE calls ADD COLUMN no_booking_reason TEXT',
  'ALTER TABLE calls ADD COLUMN summarized_at TEXT',
  'ALTER TABLE calls ADD COLUMN summary_attempts INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE calls ADD COLUMN phone_key TEXT',
  'ALTER TABLE bookings ADD COLUMN phone_key TEXT',
  'ALTER TABLE messages ADD COLUMN phone_key TEXT',
  'ALTER TABLE calls ADD COLUMN cost REAL',
  'ALTER TABLE bookings ADD COLUMN total_amount REAL',
  "ALTER TABLE bookings ADD COLUMN status TEXT NOT NULL DEFAULT 'booked'", // booked | modified | cancelled | orphaned
  'ALTER TABLE bookings ADD COLUMN guest_phone_key TEXT', // phoneKey(phone the guest gave), for last-4 lookups
  'ALTER TABLE bookings ADD COLUMN group_id TEXT', // rooms booked together share one
  'ALTER TABLE pms_payments ADD COLUMN on_paid TEXT', // the team job to create once it's paid (JSON), if any
  'ALTER TABLE pms_payments ADD COLUMN has_deposit INTEGER NOT NULL DEFAULT 0', // a booking link that includes the deposit
  'ALTER TABLE pms_payments ADD COLUMN paid_sms TEXT', // the text to send once it's paid (e.g. the booking confirmation), instead of the plain receipt
];

// Data migrations, idempotent. Intents were renamed to match the Dextr dashboard's categories.
const DATA_MIGRATIONS = [
  `UPDATE calls SET intent = CASE intent
     WHEN 'new_booking' THEN 'new_reservation' WHEN 'existing_booking' THEN 'modify_reservation'
     WHEN 'availability_or_price' THEN 'enquiry' WHEN 'property_question' THEN 'enquiry' WHEN 'event' THEN 'enquiry'
     WHEN 'speak_to_person' THEN 'callback' ELSE intent END
   WHERE intent IN ('new_booking','existing_booking','availability_or_price','property_question','event','speak_to_person')`,
];

const INDEXES = [
  `CREATE INDEX IF NOT EXISTS calls_by_caller ON calls (hotel, phone_key)`,
  `CREATE INDEX IF NOT EXISTS bookings_by_caller ON bookings (hotel, phone_key)`,
  `CREATE INDEX IF NOT EXISTS messages_by_caller ON messages (hotel, phone_key)`,
  `CREATE INDEX IF NOT EXISTS calls_by_call_time ON calls (hotel, datetime(COALESCE(started_at, created_at)))`,
  `CREATE INDEX IF NOT EXISTS bookings_by_time ON bookings (hotel, datetime(created_at))`,
  `CREATE INDEX IF NOT EXISTS bookings_by_call ON bookings (call_id)`,
];
// Superseded indexes: calls_by_time indexed the raw started_at column, which queries never matched.
const DROPPED_INDEXES = [`DROP INDEX IF EXISTS calls_by_time`];

/** Fills phone_key for rows written before the column existed. */
async function backfillPhoneKeys(db: Client) {
  for (const table of ['calls', 'bookings', 'messages']) {
    const rows = await db.execute(`SELECT rowid AS rid, phone FROM ${table} WHERE phone_key IS NULL AND phone IS NOT NULL`);
    for (const r of rows.rows) {
      const key = phoneKey(String(r.phone));
      if (key) await db.execute({ sql: `UPDATE ${table} SET phone_key = ? WHERE rowid = ?`, args: [key, r.rid] });
    }
  }
  const guests = await db.execute(`SELECT rowid AS rid, phone FROM bookings WHERE guest_phone_key IS NULL AND phone IS NOT NULL`);
  for (const r of guests.rows) {
    const key = phoneKey(String(r.phone));
    if (key) await db.execute({ sql: `UPDATE bookings SET guest_phone_key = ? WHERE rowid = ?`, args: [key, r.rid] });
  }
}

const clients = new Map<string, Promise<Client>>();

/** Opens (once per URL) a LibSQL database with our tables created. */
export function openDb(url: string): Promise<Client> {
  if (!clients.has(url)) {
    clients.set(
      url,
      (async () => {
        if (url.startsWith('file:')) mkdirSync(dirname(url.slice(5)), { recursive: true });
        const db = createClient({ url });
        // Danny's server and scripts may share the file: WAL lets readers and a writer coexist.
        if (url.startsWith('file:')) await db.execute('PRAGMA journal_mode = WAL').catch(() => undefined);
        await db.execute('PRAGMA busy_timeout = 3000').catch(() => undefined);
        for (const sql of SCHEMA) await db.execute(sql);
        for (const sql of ADDED_COLUMNS) await db.execute(sql).catch(() => undefined);
        for (const sql of DROPPED_INDEXES) await db.execute(sql);
        for (const sql of INDEXES) await db.execute(sql);
        for (const sql of DATA_MIGRATIONS) await db.execute(sql);
        await backfillPhoneKeys(db);
        return db;
      })(),
    );
    // Don't cache a failed open: the next call retries.
    clients.get(url)!.catch(() => clients.delete(url));
  }
  return clients.get(url)!;
}

export class DbUnavailable extends Error {}
const readers = new Map<string, Promise<Client>>();

/**
 * Opens another service's database for reading only: no schema, migrations or backfill (the
 * owner runs those). Throws DbUnavailable if the file isn't there yet instead of creating it.
 */
export function openReadOnly(url: string): Promise<Client> {
  if (url.startsWith('file:') && !existsSync(url.slice(5))) return Promise.reject(new DbUnavailable(`no database at ${url}`));
  if (!readers.has(url)) {
    readers.set(
      url,
      (async () => {
        const db = createClient({ url });
        await db.execute('PRAGMA busy_timeout = 3000').catch(() => undefined);
        await db.execute('PRAGMA query_only = ON').catch(() => undefined);
        return db;
      })(),
    );
    readers.get(url)!.catch(() => readers.delete(url));
  }
  return readers.get(url)!;
}
