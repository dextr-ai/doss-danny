import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadHotel } from '../hotelkit/load.js';
import { buildAssistant } from '../danny/vapi.js';

// What phone calls (Vapi) last got for each hotel, so DOSS can tell the owner whether a change still needs
// sync_phone_agent. A successful sync (DOSS or `pnpm vapi:sync`) records a hash in .doss/vapi-synced/<hotel>.

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Hash of what would be sent to Vapi (prompt, tools with their fillers, voice), with placeholder URL and secret so
 *  it depends only on the hotel and code. null if the hotel doesn't load. */
export function vapiFingerprint(dir: string, hotel: string): string | null {
  const r = loadHotel(join(dir, 'hotels'), hotel);
  if (!r.ok) return null;
  return sha256(JSON.stringify(buildAssistant(r.bundle, { publicBaseUrl: 'https://example.invalid', secret: 'fingerprint' })));
}

const syncedFile = (dir: string, hotel: string) => join(dir, '.doss', 'vapi-synced', hotel);

/** The fingerprint phone calls use, or null if no sync was recorded. */
export function syncedFingerprint(dir: string, hotel: string): string | null {
  const f = syncedFile(dir, hotel);
  return existsSync(f) ? readFileSync(f, 'utf8').trim() || null : null;
}

/** Records the hotel's current fingerprint as what phone calls use (call after a successful sync). */
export function recordSynced(dir: string, hotel: string): void {
  const fp = vapiFingerprint(dir, hotel);
  if (!fp) return;
  mkdirSync(join(dir, '.doss', 'vapi-synced'), { recursive: true });
  writeFileSync(syncedFile(dir, hotel), `${fp}\n`);
}

/** What a hotel change means for phone calls. Compares with the last sync when one is recorded, else with before. Pure. */
export function phoneAgentNote(hotel: string, fp: { before: string | null; after: string | null; synced: string | null }): string {
  const needsSync = fp.synced !== null ? fp.after !== fp.synced : fp.after !== fp.before;
  if (needsSync) return `Danny's voice prompt, tools or voice differ from what phone calls use: live calls pick this up after sync_phone_agent for ${hotel} (a person approves it).`;
  if (fp.after !== fp.before) return 'Live on the next call. Phone calls already use this; no sync needed.';
  return 'Live on the next call.';
}
