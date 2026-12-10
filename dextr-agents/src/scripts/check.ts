// The meta-prompter check: loads every hotel folder (schemas, value refs) and lints it
// (depends_on, tool switches, PMS capabilities, stray literals). Exit 1 on any error.
// DOSS runs this before submitting a change; CI should too.
//   pnpm check [hotelsDir] [slug] [--strict]   (--strict: warnings fail too)
import { listHotels, loadHotel } from '../hotelkit/load.js';
import { lintBundle } from '../hotelkit/lint.js';
import { buildSystemPrompt } from '../hotelkit/prompt.js';
import { toolRegistry } from '../danny/tools.js';
import { hotelsDir } from '../paths.js';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const strict = process.argv.includes('--strict');
const dir = args[0] ?? hotelsDir();
let failed = false;
for (const slug of args[1] ? [args[1]] : listHotels(dir)) {
  const r = loadHotel(dir, slug);
  if (!r.ok) {
    failed = true;
    console.log(`FAIL ${slug}\n  - ${r.errors.join('\n  - ')}`);
    continue;
  }
  const issues = lintBundle(r.bundle, toolRegistry);
  const errors = issues.filter((i) => i.level === 'error');
  const warnings = issues.filter((i) => i.level === 'warning');
  if (errors.length || (strict && warnings.length)) failed = true;
  const b = r.bundle;
  console.log(
    `${errors.length ? 'FAIL' : 'ok  '} ${slug}: ${b.sections.length} sections, ${b.kb.length} KB topics, voice prompt ${buildSystemPrompt(b, 'voice').length} chars` +
      (issues.length ? `, ${errors.length} errors, ${warnings.length} warnings` : ''),
  );
  for (const i of issues) console.log(`  ${i.level === 'error' ? 'error' : 'warn '} ${i.file}: ${i.message}`);
}
process.exit(failed ? 1 : 0);
