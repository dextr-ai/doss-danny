import { describe, expect, it } from 'vitest';
import { createClient } from '@libsql/client';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/store.js';

describe('openDb migrations', () => {
  it('upgrades a database created before phone_key existed and backfills keys', async () => {
    const url = `file:${join(tmpdir(), `dextr-legacy-${randomUUID()}.db`)}`;
    const old = createClient({ url });
    // Schema as first shipped (no phone_key / summary_attempts).
    await old.execute(`CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, hotel TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), call_id TEXT, guest_name TEXT, phone TEXT, reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open')`);
    await old.execute(`CREATE TABLE bookings (id INTEGER PRIMARY KEY AUTOINCREMENT, hotel TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), call_id TEXT, external_id TEXT NOT NULL, pms_reservation_id TEXT, guest_name TEXT, phone TEXT, details TEXT NOT NULL)`);
    await old.execute(`CREATE TABLE calls (id TEXT PRIMARY KEY, hotel TEXT NOT NULL, phone TEXT, started_at TEXT, ended_at TEXT, ended_reason TEXT, duration_s REAL, transcript TEXT, summary TEXT, intent TEXT, outcome TEXT, guest_name TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
    await old.execute(`INSERT INTO messages (hotel, phone, reason) VALUES ('h', '(555) 555-0100', 'r')`);
    await old.execute(`INSERT INTO calls (id, hotel, phone) VALUES ('c', 'h', '+15555550100')`);
    old.close();

    const db = await openDb(url);
    expect((await db.execute(`SELECT phone_key FROM messages`)).rows[0].phone_key).toBe('15555550100');
    expect((await db.execute(`SELECT phone_key, summary_attempts FROM calls`)).rows[0]).toMatchObject({ phone_key: '15555550100', summary_attempts: 0 });
  });
});
