// Routes a Vapi phone number through Danny's caller personalization:
// detaches the fixed assistant so Vapi sends assistant-request to /vapi/<hotel>/events,
// where Danny looks up the caller and answers with the hotel's assistant + overrides.
//   pnpm vapi:route-number <hotel-slug> <+1number> [--dry-run]
// The phone number's current config is backed up to data/vapi-backups/ first.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadHotelOrThrow } from '../hotelkit/load.js';
import { hotelsDir, repoRoot } from '../paths.js';

const [slug, number] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const dryRun = process.argv.includes('--dry-run');
if (!slug || !number) throw new Error('usage: pnpm vapi:route-number <hotel-slug> <+1number> [--dry-run]');
const { VAPI_API_KEY: key, PUBLIC_BASE_URL: publicBaseUrl, VAPI_SERVER_SECRET: secret } = process.env;
if (!key || !publicBaseUrl || !secret) throw new Error('VAPI_API_KEY, PUBLIC_BASE_URL and VAPI_SERVER_SECRET must be set (webhooks are refused without the secret)');

const bundle = loadHotelOrThrow(hotelsDir(), slug);
if (!bundle.hotel.vapi.assistant_id) throw new Error(`hotels/${slug}/hotel.yaml has no vapi.assistant_id; run vapi:sync first`);

const vapi = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`https://api.vapi.ai${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`Vapi ${method} ${path} ${res.status}: ${JSON.stringify(json).slice(0, 500)}`);
  return json;
};

const numbers = (await vapi('GET', '/phone-number')) as { id: string; number?: string; assistantId?: string }[];
const digits = (n: string) => n.replace(/\D/g, '').slice(-10);
const phone = numbers.find((p) => p.number && digits(p.number) === digits(number));
if (!phone) throw new Error(`No Vapi phone number matches ${number}`);

const patch = {
  assistantId: null,
  squadId: null,
  workflowId: null,
  server: { url: `${publicBaseUrl.replace(/\/$/, '')}/vapi/${slug}/events`, ...(secret ? { headers: { 'x-vapi-secret': secret } } : {}) },
};
console.log(`${phone.number}: currently assistant ${phone.assistantId ?? '(none)'}; will route assistant-request to ${patch.server.url}`);
if (dryRun) process.exit(0);

const backups = join(repoRoot(), 'data', 'vapi-backups');
mkdirSync(backups, { recursive: true });
const file = join(backups, `phone-${phone.id}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
writeFileSync(file, JSON.stringify(phone, null, 2));
await vapi('PATCH', `/phone-number/${phone.id}`, patch);
console.log(`routed ${phone.number} through Danny (${slug}); previous config saved to ${file}`);
