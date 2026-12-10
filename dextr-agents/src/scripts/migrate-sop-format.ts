// One-off: converts a hotel's sop.md files from the note-line format ("# Title" and a hidden
// <!-- dextr: {codified_in, not_enforced, danny_reads, sample, synced} --> line) to the frontmatter format
// (src/hotelkit/sop.ts). Mechanical: the title moves into frontmatter, danny_reads and sample are kept,
// not_enforced sentences move out of the text into "## Not live yet", codified_in goes (links are derived now),
// and "## Linked files" is generated. A converted topic is stamped only if it was in step in the old format (its
// note's synced matched the old fingerprint); any other comes out "not put into effect yet", for DOSS or
// pnpm sop:confirm to confirm after a review.
// Rewriting typed values as {{facts.x}} / {{explain.x}} placeholders is content work, not done here.
// Idempotent: a topic already in frontmatter format is left alone.
//   node --import tsx src/scripts/migrate-sop-format.ts <hotel folder> [...]
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { loadHotel } from '../hotelkit/load.js';
import type { HotelBundle } from '../hotelkit/schema.js';
import { formatSopFile, linkedFiles, restampText, SOP_FILE, topicDirs, TOPICS_DIR, withLinkedFiles } from '../hotelkit/sop.js';

const NOTE = /^<!--\s*dextr:\s*([\s\S]*?)\s*-->\s*$/;
type OldNote = { codified_in?: string[]; not_enforced?: string[]; danny_reads?: boolean; sample?: boolean; synced?: string };
type OldTopic = { title: string; note: OldNote; body: string };

// ---- not_enforced entries are whole sentences or list items of the text ----

const norm = (s: string) => s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();
const LIST = /^(\s*(?:[-*+]|\d+\.)\s+)/;

/** The text as blocks of sentences: paragraphs are joined across line breaks, list items stand alone. */
function sentenceBlocks(body: string): { prefix: string; sentences: string[] }[] {
  const blocks: { prefix: string; text: string }[] = [];
  for (const line of body.split('\n')) {
    const item = line.match(LIST);
    const last = blocks[blocks.length - 1];
    if (!line.trim()) blocks.push({ prefix: '', text: '' });
    else if (item || /^#/.test(line)) blocks.push({ prefix: item ? item[1].trim() + ' ' : '', text: item ? line.slice(item[1].length) : line });
    else if (last && last.text) last.text += ` ${line.trim()}`;
    else blocks.push({ prefix: '', text: line });
  }
  return blocks.map((b) => ({ prefix: b.prefix, sentences: b.text ? b.text.split(/(?<=[.!?])\s+(?=[A-Z0-9"'“$])/).map(norm) : [] }));
}

/** The text without the given sentences/list items (matched after normalising spaces and quotes), and the ones it didn't find. */
function withoutSentences(body: string, drop: string[]): { text: string; unmatched: string[] } {
  const gone = new Set(drop.map(norm));
  const blocks = sentenceBlocks(body);
  const found = new Set(blocks.flatMap((b) => b.sentences));
  const text = blocks
    .map((b) => {
      if (!b.sentences.length) return '';
      const kept = b.sentences.filter((s) => !gone.has(s));
      return kept.length ? `${b.prefix}${kept.join(' ')}` : null;
    })
    .filter((x): x is string => x !== null)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { text, unmatched: [...gone].filter((x) => !found.has(x)) };
}

/** An old-format sop.md's title, note and text; null if it isn't in the old format. */
function parseOld(file: string, raw: string): OldTopic | null {
  const lines = raw.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
  const t = lines.findIndex((l) => l.trim());
  const title = lines[t]?.match(/^#\s+(.+)$/)?.[1]?.trim();
  if (!title) return null;
  const n = lines.findIndex((l, i) => i > t && l.trim());
  const note = lines[n]?.match(NOTE);
  if (!note) throw new Error(`${file}: "# ${title}" without a dextr note`);
  return { title, note: (parseYaml(note[1]) ?? {}) as OldNote, body: lines.slice(n + 1).join('\n').trim() };
}

/** An old topic in the new format, without its "Linked files" yet, and the not_enforced entries that aren't a whole sentence of its text. */
function convert({ title, note, body }: OldTopic): { text: string; unmatched: string[] } {
  const notLiveYet = (note.not_enforced ?? []).map(norm);
  const kept = withoutSentences(body, notLiveYet);
  return { text: formatSopFile({ title, danny_reads: note.danny_reads ?? true, sample: note.sample ?? false, allow_literals: [] }, kept.text, notLiveYet, []), unmatched: kept.unmatched };
}

// ---- the old format's fingerprint: the topic's text and note, plus the values of everything it cited ----

const lookup = (root: unknown, path: string) => path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), root);
function withoutEmpty(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(withoutEmpty);
  if (!v || typeof v !== 'object') return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    const y = withoutEmpty(x);
    const empty = y === undefined || (Array.isArray(y) && !y.length) || (!!y && typeof y === 'object' && !Array.isArray(y) && !Object.keys(y).length);
    if (!empty) out[k] = y;
  }
  return out;
}
function oldStamp(b: HotelBundle, t: OldTopic): string {
  const cited = t.note.codified_in ?? [];
  const state = cited.map((c) => {
    const [kind, ...rest] = c.split('.');
    const ref = rest.join('.');
    const value =
      kind === 'rules' ? (b.rules as Record<string, unknown>)[ref] : kind === 'facts' ? lookup(b.facts, ref) : kind === 'prompt' ? b.sections.find((x) => x.id === ref)?.body : kind === 'kb' ? b.kb.find((x) => x.id === ref)?.body : ref;
    return [c, withoutEmpty(value) ?? null];
  });
  const topic = [t.title, norm(t.body.replace(/<!--[\s\S]*?-->/g, '').trim()), cited, t.note.not_enforced ?? [], t.note.danny_reads ?? true];
  return createHash('sha256').update(JSON.stringify([topic, state])).digest('hex').slice(0, 12);
}

function migrate(hotelDir: string): void {
  const load = () => {
    const r = loadHotel(dirname(hotelDir), basename(hotelDir));
    if (!r.ok) throw new Error(`${hotelDir} doesn't load:\n- ${r.errors.join('\n- ')}`);
    return r.bundle;
  };
  // Which topics were in step, judged by the old fingerprint against the hotel as it is now.
  const old = load();
  const out = new Map<string, string>();
  const wasInStep = new Set<string>();
  const unmatched: string[] = [];
  for (const folder of topicDirs(hotelDir)) {
    const file = `${TOPICS_DIR}/${folder}/${SOP_FILE}`;
    const t = parseOld(file, readFileSync(join(hotelDir, file), 'utf8'));
    if (!t) continue;
    if (t.note.synced && String(t.note.synced) === oldStamp(old, t)) wasInStep.add(file);
    const c = convert(t);
    unmatched.push(...c.unmatched.map((x) => `${file}: "${x}"`));
    out.set(file, c.text);
  }
  // A not_enforced entry that isn't a whole sentence of the text would stay in it (and reach Danny) as well as move under
  // "Not live yet": stop before writing anything, for a person to make them match.
  if (unmatched.length) throw new Error(`not_enforced entries that aren't a whole sentence or list item of the text (fix the old file, then run again):\n- ${unmatched.join('\n- ')}`);
  if (!out.size) return console.log(`skip ${hotelDir}: already in frontmatter format`);
  for (const [file, text] of out) writeFileSync(join(hotelDir, file), text);
  const converted = [...out.keys()];

  // Linked files, then the stamp (it covers them), from the hotel as it now loads.
  const before = load();
  for (const s of before.sop!.sections.filter((x) => converted.includes(x.file))) {
    const path = join(hotelDir, s.file);
    writeFileSync(path, withLinkedFiles(readFileSync(path, 'utf8'), linkedFiles(before, s)));
  }
  for (const s of load().sop!.sections.filter((x) => wasInStep.has(x.file))) {
    const path = join(hotelDir, s.file);
    writeFileSync(path, restampText(readFileSync(path, 'utf8'), s.stamp));
  }
  const unstamped = converted.filter((f) => !wasInStep.has(f));
  console.log(`ok   ${hotelDir}: ${converted.length} topics converted${unstamped.length ? `; not in step before, so not stamped: ${unstamped.join(', ')}` : ''}`);
}

const dirs = process.argv.slice(2);
if (!dirs.length) {
  console.error('usage: node --import tsx src/scripts/migrate-sop-format.ts <hotel folder> [...]');
  process.exit(1);
}
for (const d of dirs) migrate(d.replace(/\/+$/, ''));
