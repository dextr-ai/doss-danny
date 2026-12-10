// Pushes a hotel's compiled assistant (prompt + tools) to Vapi.
//   pnpm vapi:sync <hotel-slug> [--dry-run]
// Updates hotel.yaml's vapi.assistant_id in place if set; otherwise creates a new assistant and prints its ID.
// The current Vapi config is backed up to data/vapi-backups/ before every update.
import { syncPhoneAgent } from '../danny/vapi-sync.js';
import { recordSynced } from '../doss/phone-sync.js';
import { repoRoot } from '../paths.js';

const [slug] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
if (!slug) throw new Error('usage: pnpm vapi:sync <hotel-slug> [--dry-run]');
const r = await syncPhoneAgent(slug, { dryRun: process.argv.includes('--dry-run') });
if (r.action !== 'dry_run') recordSynced(repoRoot(), slug); // so DOSS knows what phone calls use
if (r.action === 'dry_run') console.log(JSON.stringify(r.assistant, null, 2));
else if (r.action === 'created') console.log(`created ${r.name} (${r.assistant_id}). ${r.next}`);
else console.log(`updated ${r.name} (${r.assistant_id}); previous config saved to ${r.backup}`);
