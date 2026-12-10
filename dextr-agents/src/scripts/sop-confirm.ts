import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadHotel } from '../hotelkit/load.js';
import { checkTopicText, linkedFiles, restampText, withLinkedFiles } from '../hotelkit/sop.js';
import { hotelsDir } from '../paths.js';

// For the Dextr team: confirms SOP topics after reviewing them by hand (DOSS does this itself through
// update_hotel). Rewrites each topic's "Linked files", then stamps it, unless its text still has problems
// (e.g. a typed value), in which case the topic isn't touched.
//   pnpm sop:confirm <slug> [topic ...]     (a topic by id or folder name: pets or 20-pets)

const [slug, ...only] = process.argv.slice(2);
if (!slug) {
  console.error('usage: pnpm sop:confirm <slug> [topic ...]');
  process.exit(1);
}
const load = () => {
  const r = loadHotel(hotelsDir(), slug);
  if (!r.ok || !r.bundle.sop) {
    console.error(r.ok ? `${slug} has no topics/ folder` : r.errors.join('\n'));
    process.exit(1);
  }
  return r.bundle;
};
const picked = (file: string, id: string) => !only.length || only.includes(id) || only.includes(file.split('/')[1]);
const path = (file: string) => join(hotelsDir(), slug, file);

// Topics whose text still has problems (e.g. a typed value) are left exactly as they are, so one in step stays in
// step. The rest get their "Linked files" (derived, and covered by the stamp), then the stamp.
const before = load();
const ok = new Set<string>();
// Topics that can't be read (e.g. a "Not live yet" line that isn't a heading) are never confirmed: say why.
// A problem starts with its file, topics/NN-<topic>/sop.md: match the folder exactly, by id or folder name.
const folderOf = (p: string) => p.match(/^topics\/([^/]+)\//)?.[1];
const unreadable = before.sop!.problems.filter((p) => !only.length || only.some((t) => folderOf(p) === t || folderOf(p)?.replace(/^\d+-/, '') === t));
for (const p of unreadable) console.log(`skip ${p}`);
let failed = unreadable.length > 0;
for (const s of before.sop!.sections.filter((x) => picked(x.file, x.id))) {
  const problems = checkTopicText(before, s).filter((i) => i.level === 'error');
  if (problems.length) {
    failed = true;
    console.log(`skip ${s.file}:\n${problems.map((p) => `  - ${p.message}`).join('\n')}`);
    continue;
  }
  ok.add(s.file);
  writeFileSync(path(s.file), withLinkedFiles(readFileSync(path(s.file), 'utf8'), linkedFiles(before, s)));
}
for (const s of load().sop!.sections.filter((x) => ok.has(x.file))) {
  writeFileSync(path(s.file), restampText(readFileSync(path(s.file), 'utf8'), s.stamp));
  console.log(`ok   ${s.file}`);
}
process.exit(failed ? 1 : 0);
