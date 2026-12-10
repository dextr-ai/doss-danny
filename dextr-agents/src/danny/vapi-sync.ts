import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadHotelOrThrow } from '../hotelkit/load.js';
import { hotelsDir, repoRoot } from '../paths.js';
import { buildAssistant } from './vapi.js';

// Pushes a hotel's compiled phone assistant (prompt + tools + voice) to Vapi. Used by `pnpm vapi:sync` and by
// DOSS's sync_phone_agent tool (after a person approves). The current Vapi config is backed up first.

export type SyncResult = { action: 'updated' | 'created' | 'dry_run'; assistant_id?: string; name?: string; backup?: string; assistant?: unknown; next?: string };

export async function syncPhoneAgent(slug: string, opts: { dryRun?: boolean; env?: NodeJS.ProcessEnv } = {}): Promise<SyncResult> {
  const env = opts.env ?? process.env;
  const { VAPI_API_KEY: key, PUBLIC_BASE_URL: publicBaseUrl, VAPI_SERVER_SECRET: secret } = env;
  if (!key || !publicBaseUrl || !secret) throw new Error('VAPI_API_KEY, PUBLIC_BASE_URL and VAPI_SERVER_SECRET must be set (webhooks are refused without the secret)');
  const bundle = loadHotelOrThrow(hotelsDir(), slug);
  const assistant = buildAssistant(bundle, { publicBaseUrl, secret });
  if (opts.dryRun) return { action: 'dry_run', assistant };

  const vapi = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`https://api.vapi.ai${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(`Vapi ${method} ${path} ${res.status}: ${JSON.stringify(json).slice(0, 500)}`);
    return json as { id: string; name: string };
  };

  const id = bundle.hotel.vapi.assistant_id;
  if (!id) {
    const created = await vapi('POST', '/assistant', assistant);
    return { action: 'created', assistant_id: created.id, name: created.name, next: `Add it to hotels/${slug}/hotel.yaml as vapi.assistant_id.` };
  }
  const current = await vapi('GET', `/assistant/${id}`);
  const backups = join(repoRoot(), 'data', 'vapi-backups');
  mkdirSync(backups, { recursive: true });
  const backup = join(backups, `${id}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  writeFileSync(backup, JSON.stringify(current, null, 2));
  const updated = await vapi('PATCH', `/assistant/${id}`, assistant);
  return { action: 'updated', assistant_id: updated.id, name: updated.name, backup };
}
