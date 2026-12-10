// DOSS's typed edits to a hotel's meta-prompt (SOP, prompt sections, KB, facts, settings, tools). Each edit is
// one BAML function call (baml_src/edits.baml) that returns a validated structure; this module renders it into
// the file deterministically (frontmatter, YAML with comments kept, depends_on computed from the text). Edits run
// in order on a scratch copy of the hotel, so later ones see earlier ones; the caller applies the resulting file
// changes atomically (applyHotelChanges in tools.ts).
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { CST, isScalar, Parser, parseDocument, stringify, visit, type Document } from 'yaml';
import { b as baml } from './baml_client/index.js';
import TypeBuilder from './baml_client/type_builder.js';
import { configType, CONFIG_TYPES, RulesSchema } from '../hotelkit/configs/index.js';
import { loadHotel, splitFrontmatter, topicFileId, topicFileName } from '../hotelkit/load.js';
import type { HotelBundle } from '../hotelkit/schema.js';
import { commentsBlanked, explainContext, explainRefs, formatSopFile, inStep, linkedFiles, restampText, SOP_FILE, specialSection, stampOf, TOPIC_DIR_NAME, topicDirs, topicFiles, TOPICS_DIR, withLinkedFiles } from '../hotelkit/sop.js';
import { explainConfig } from '../hotelkit/configs/index.js';
import { toolRegistry } from '../danny/tools.js';

export const EDIT_KINDS = ['facts', 'setting', 'unset_setting', 'tools', 'prompt', 'kb', 'sop', 'delete'] as const;
export type HotelEdit = { kind: (typeof EDIT_KINDS)[number]; target: string; instruction: string };

/** The BAML functions used (swappable in tests). */
export type Editor = Pick<typeof baml, 'EditSopTopic' | 'EditPromptSection' | 'EditKbTopic' | 'EditFacts' | 'EditSetting' | 'EditToolSwitches'>;

const ID = /^[a-z0-9-]+$/;
const KIND_ORDER: HotelEdit['kind'][] = ['facts', 'setting', 'unset_setting', 'tools', 'prompt', 'kb', 'sop', 'delete'];

// ---- context: what exists in the hotel, for the model ----

function flatten(x: unknown, prefix = ''): string[] {
  if (x && typeof x === 'object' && !Array.isArray(x)) return Object.entries(x).flatMap(([k, v]) => flatten(v, prefix ? `${prefix}.${k}` : k));
  return [`${prefix}: ${JSON.stringify(x)}`];
}

/** A compact view of the hotel's configuration for the editing model. */
export function editContext(bundle: HotelBundle): string {
  const ctx = explainContext(bundle);
  const topics = bundle.sop?.sections ?? [];
  const shownBy = (key: string) => topics.filter((s) => explainRefs(s.body).includes(key)).map((s) => s.id);
  const settings = CONFIG_TYPES.map((t) => {
    const text = explainConfig(bundle.rules, t.key, ctx);
    const shown = shownBy(t.key);
    return `- ${t.key} (${t.title})${shown.length ? `, shown by the topic ${shown.join(', ')}` : ''}: ${text ? `{{explain.${t.key}}} says:\n${text.replace(/^/gm, '    ')}` : 'not set'}`;
  });
  const tools = toolRegistry.map((t) => `- ${t.name}: ${(['voice', 'text'] as const).filter((c) => bundle.tools[t.name]?.channels.includes(c)).join(', ') || 'off'}`);
  return [
    `Hotel: ${bundle.hotel.name} (${bundle.hotel.timezone}). Rooms: ${Object.entries(bundle.hotel.rooms).map(([id, n]) => `${n} (${id})`).join(', ')}.`,
    `Facts (use as {{facts.path}}):\n${flatten(bundle.facts).map((l) => `- ${l}`).join('\n')}`,
    `Built-in facts: facts.agent_name, facts.hotel_name, facts.timezone.`,
    `Settings (rules.yaml; text can use one value as {{rules.path}}; SOP text shows a whole setting as {{explain.<key>}}, in exactly one topic):\n${settings.join('\n')}`,
    `Tools (on for which agents):\n${tools.join('\n')}`,
    `Prompt sections: ${bundle.sections.map((s) => `${s.id}${s.locked ? ' (locked)' : ` (${s.file})`}`).join(', ')}.`,
    `KB topics: ${bundle.kb.map((k) => `${k.id} "${(k as { title: string }).title}"${k.locked ? '' : ` (${k.file})`}`).join(', ')}.`,
    `SOP topics: ${topics.map((s) => `${s.id} "${s.title}" (${s.file})`).join('; ')}.`,
  ].join('\n\n');
}

// ---- rendering ----

/** depends_on for a body: the {{facts}}/{{rules}} values and tools it uses. */
export function dependsOn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\{\{\s*((?:facts|rules)\.[\w.]+)\s*\}\}/g)) if (!out.includes(m[1])) out.push(m[1]);
  for (const t of toolRegistry) if (new RegExp(`\\b${t.name}\\b`).test(text) && !out.includes(`tool.${t.name}`)) out.push(`tool.${t.name}`);
  return out;
}

const scalar = (x: unknown) => stringify(x).trim();
/** YAML frontmatter with lists written inline, like the hand-written files. */
const frontmatter = (meta: Record<string, unknown>) =>
  `---\n${Object.entries(meta).map(([k, v]) => `${k}: ${Array.isArray(v) ? `[${v.map(scalar).join(', ')}]` : scalar(v)}`).join('\n')}\n---\n`;
const cleanBody = (body: string) => body.replace(/^\s*#\s+.+\n/, '').replace(/<!--[\s\S]*?-->/g, '').trim();
/** An SOP body from the model: no frontmatter, title, "Not live yet" or "Linked files" (those are written by code). */
const sopBody = (text: string) => {
  const lines = text.replace(/^---\n[\s\S]*?\n---\n/, '').split('\n');
  // Cut where the parser would see "Not live yet" or "Linked files" in any form ("### Not live yet:" too).
  const blanked = commentsBlanked(lines.join('\n'));
  const at = blanked.findIndex((l) => specialSection(l));
  return cleanBody((at < 0 ? lines : lines.slice(0, at)).join('\n'));
};
/** A frontmatter list field of an existing file (e.g. allow_literals), kept through an edit. */
const keptList = (text: string, key: string) => {
  const v = (splitFrontmatter(text).meta as Record<string, unknown>)[key];
  return Array.isArray(v) ? v.map(String) : [];
};
/** The owner's private notes (HTML comments other than DOSS's own) in a file, kept through an edit. */
const privateNotes = (text: string) => (text.match(/<!--[\s\S]*?-->/g) ?? []).filter((c) => !/^<!--\s*dextr:/.test(c));
const withNotes = (body: string, before: string) => [body, ...privateNotes(before)].join('\n\n');

/** A topic folder (NN-<topic>) by its topic id, or undefined. */
const topicFolder = (hotelDir: string, topic: string) => topicDirs(hotelDir).find((f) => f.replace(/^\d+-/, '') === topic);

/** An existing prompt or KB file by id, anywhere under topics/ (path relative to the hotel folder), or undefined. */
function topicFile(hotelDir: string, kind: 'prompt' | 'kb', id: string): string | undefined {
  for (const folder of topicDirs(hotelDir)) {
    const name = readdirSync(join(hotelDir, TOPICS_DIR, folder)).find((f) => {
      const what = topicFileId(folder, f);
      return what?.kind === kind && what.id === id;
    });
    if (name) return `${TOPICS_DIR}/${folder}/${name}`;
  }
  return undefined;
}

/** Whether a shared base prompt section has this id (hotels/_base/prompt/NN-<id>.md). */
const isBaseSection = (baseDir: string, id: string) =>
  existsSync(join(baseDir, 'prompt')) && readdirSync(join(baseDir, 'prompt')).some((f) => f.replace(/^\d+-/, '').replace(/\.md$/, '') === id);

/** The next free topic number: 5 after the highest. */
const nextTopicNumber = (hotelDir: string) => Math.max(0, ...topicDirs(hotelDir).map((f) => Number(f.match(/^(\d+)-/)?.[1] ?? 0))) + 5;

/**
 * Where a prompt or KB edit writes: the existing file with that id, or a new one in the topic it names
 * ("<topic>/<id>"). A new file must name a topic whose folder exists (or is made by a sop edit in the same call).
 */
function promptOrKbFile(hotelDir: string, kind: 'prompt' | 'kb', target: string): { id: string; file: string; existing: boolean } {
  const m = target.match(/^(?:([a-z0-9-]+)\/)?([a-z0-9-]+)$/);
  const what = kind === 'prompt' ? 'Prompt section' : 'KB topic';
  if (!m) throw new Error(`${what} targets are <id> or <topic>/<id> in lower-case words with dashes, not "${target}".`);
  const [, topic, id] = m;
  const existing = topicFile(hotelDir, kind, id);
  if (existing) {
    if (topic && existing.split('/')[1].replace(/^\d+-/, '') !== topic) throw new Error(`${what} "${id}" is in ${existing}, not in the topic "${topic}": edit it as "${id}" (moving it to another topic isn't supported).`);
    return { id, file: existing, existing: true };
  }
  if (!topic) throw new Error(`There's no ${what.toLowerCase()} "${id}" yet. A new one belongs to an SOP topic: target it as "<topic>/${id}" (e.g. "amenities/${id}").`);
  const folder = topicFolder(hotelDir, topic);
  if (!folder) throw new Error(`There's no SOP topic "${topic}" for the new ${what.toLowerCase()} "${id}". Pick one of ${topicDirs(hotelDir).map((f) => f.replace(/^\d+-/, '')).join(', ')}, or add a sop edit for "${topic}" in the same call.`);
  return { id, file: `${TOPICS_DIR}/${folder}/${topicFileName(folder, kind, id)}`, existing: false };
}

/** The next KB `order` (KB index position): one after the hotel's highest. */
function nextKbOrder(bundle: HotelBundle): number {
  return Math.max(0, ...bundle.kb.filter((k) => !k.locked).map((k) => k.order ?? 0)) + 1;
}

// ---- settings: the setting's zod schema becomes a BAML type at runtime ----

type JS = Record<string, any>;
/** JSON Schema (from zod) -> BAML source for a dynamic type: classes for objects, literal unions for enums. */
export function jsonSchemaToBaml(root: JS, rootName: string): { src: string; type: string } {
  const classes: string[] = [];
  let n = 0;
  const wrap = (x: string) => (x.includes('|') && !x.startsWith('(') ? `(${x})` : x);
  const t = (s: JS, hint: string): string => {
    if (s.anyOf || s.oneOf) {
      const parts = (s.anyOf ?? s.oneOf) as JS[];
      const nonNull = parts.filter((p) => p.type !== 'null');
      const inner = nonNull.map((p, i) => t(p, `${hint}${i}`)).join(' | ');
      return parts.length !== nonNull.length ? `(${inner})?` : nonNull.length > 1 ? `(${inner})` : inner;
    }
    if (s.enum) return s.enum.map((v: unknown) => JSON.stringify(v)).join(' | ');
    if (s.const !== undefined) return JSON.stringify(s.const);
    switch (s.type) {
      case 'string':
        return 'string';
      case 'integer':
        return 'int';
      case 'number':
        return 'float';
      case 'boolean':
        return 'bool';
      case 'array':
        return `${wrap(t(s.items ?? {}, `${hint}Item`))}[]`;
      case 'object': {
        if (!s.properties) return `map<string, ${t(s.additionalProperties ?? { type: 'string' }, `${hint}Value`)}>`;
        const name = `${hint.replace(/[^A-Za-z0-9]/g, '')}${n++ ? n : ''}`;
        const req = new Set<string>(s.required ?? []);
        const props = Object.entries(s.properties as Record<string, JS>).map(([k, v]) => {
          const ty = t(v, name + k[0].toUpperCase() + k.slice(1));
          const opt = !req.has(k) && !ty.endsWith('?') ? '?' : '';
          return `  ${k} ${ty}${opt}${v.description ? ` @description(${JSON.stringify(v.description)})` : ''}`;
        });
        classes.push(`class ${name} {\n${props.join('\n')}\n}`);
        return name;
      }
      default:
        return 'string';
    }
  };
  const type = t(root, rootName);
  return { src: classes.join('\n\n'), type };
}

// ---- YAML written back with the smallest change: untouched lines keep their layout and comments ----

const YAML_OUT = { lineWidth: 0 } as const;

/**
 * New text values that look like times, dates or numbers ("08:00", "2027-01-10", "+13855550101") are written in
 * quotes, like the rest of the hotel's files, so no YAML reader takes them for a number or a date.
 */
function quoteAmbiguous(doc: Document) {
  visit(doc, {
    Scalar(_key, node) {
      if (isScalar(node) && typeof node.value === 'string' && !node.type && /^[-+0-9.:\s]+$|^\d{4}-\d{2}-\d{2}/.test(node.value)) node.type = 'QUOTE_DOUBLE';
    },
  });
}

/** "[ a, b ]" → "[a, b]" for YAML flow lists, using yaml's own parser so scalars are never touched. */
type CstNode = { type?: string; source?: string; start?: CstNode | CstNode[]; end?: CstNode[]; items?: { start?: CstNode[] }[]; [k: string]: unknown };
function unpadLists(text: string): string {
  const fix = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    const n = node as CstNode;
    if (n.type === 'flow-collection' && (n.start as CstNode | undefined)?.source === '[') {
      const first = n.items?.[0];
      if (first?.start) first.start = first.start.filter((t) => t.type !== 'space');
      if (n.end) {
        const close = n.end.findIndex((t) => t.type === 'flow-seq-end');
        n.end = n.end.filter((t, i) => !(t.type === 'space' && i < close));
      }
      // The space before "]" can also sit at the end of the last item's scalar.
      const last = n.items?.at(-1) as { value?: CstNode } | undefined;
      if (last?.value?.end && last.value.type?.endsWith('scalar')) last.value.end = last.value.end.filter((t) => t.type !== 'space');
    }
    for (const v of Object.values(n)) (Array.isArray(v) ? v.forEach(fix) : fix(v));
  };
  let out = '';
  for (const tok of new Parser().parse(text)) {
    fix(tok);
    out += CST.stringify(tok);
  }
  return out;
}

/**
 * Rewrites one top-level key of a YAML file in place: only that key's lines are re-rendered (with `change`
 * applied to them), every other line stays byte for byte. A new key is appended; `null` from change deletes it.
 */
export function editTopLevel(text: string, key: string, change: (doc: Document) => void): string {
  const doc = parseDocument(text, { keepSourceTokens: true });
  const items = (doc.contents as { items?: { key: { value?: unknown; range?: number[] }; value?: { range?: number[] } }[] } | null)?.items ?? [];
  const i = items.findIndex((p) => p.key?.value === key);
  // The key's text: from its first line to the next top-level key (so comments above the next key stay with it).
  const lineStart = (pos: number) => text.lastIndexOf('\n', pos - 1) + 1;
  const start = i >= 0 ? lineStart(items[i].key.range![0]) : text.length;
  const end = i >= 0 ? (items[i + 1] ? lineStart(items[i + 1].key.range![0]) : text.length) : text.length;
  const slice = text.slice(start, end);
  // Comments directly above the next key belong to it, not to this one.
  const own = i >= 0 && items[i + 1] ? slice.replace(/(\n(?:#[^\n]*\n)+)$/, '\n') : slice;
  const trailing = slice.slice(own.length);
  const sub = parseDocument(i >= 0 ? own : '');
  change(sub);
  quoteAmbiguous(sub);
  const rendered = sub.contents === null || (sub.contents as { items?: unknown[] }).items?.length === 0 ? '' : sub.toString(YAML_OUT);
  // The yaml library pads every one-line list ("[ a, b ]"); keep the file's own style when it writes them unpadded.
  const out = /\[[^\s\]]/.test(text) && !/\[ /.test(text) ? unpadLists(rendered) : rendered;
  const before = text.slice(0, start);
  return `${before}${before && !before.endsWith('\n') && out ? '\n' : ''}${out}${trailing}${text.slice(end)}`;
}
const isMap = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const isEmpty = (x: unknown) => (Array.isArray(x) && !x.length) || (isMap(x) && !Object.keys(x).length);

/** A new value for a map: a list of items is written one item per line ("- { a: 1 }") when the map's other lists are. */
function styledLikeSiblings(doc: Document, path: (string | number)[], value: unknown) {
  const node = doc.createNode(value) as { items?: { flow?: boolean }[] };
  const parent = doc.getIn(path, true) as { items?: { value?: { items?: { flow?: boolean }[] } }[] } | undefined;
  const siblings = parent?.items?.map((p) => p.value as { flow?: boolean; items?: { flow?: boolean }[] } | undefined) ?? [];
  if (Array.isArray(value)) {
    // A list of maps: one item per line when the lists beside it are. A list of plain values: [a, b] when theirs are.
    if (siblings.some((v) => v?.items?.[0]?.flow)) for (const item of node.items ?? []) if (item && typeof item === 'object') item.flow = true;
    if (value.every((x) => typeof x !== 'object') && siblings.some((v) => v?.flow && Array.isArray(v.items))) (node as { flow?: boolean }).flow = true;
  }
  return node;
}

/** Sets `next` at `path`, touching only what differs: keys are merged, removed keys deleted, equal values left alone. */
function setMinimal(doc: Document, path: (string | number)[], next: unknown) {
  const node = doc.getIn(path, true) as { toJSON?: () => unknown } | undefined;
  const cur = node?.toJSON ? node.toJSON() : doc.getIn(path);
  if (JSON.stringify(cur) === JSON.stringify(next)) return;
  // The same value spelled differently (the model wrote "11547" for 11547): keep the file's own.
  if ((typeof cur === 'number' || typeof cur === 'string') && (typeof next === 'number' || typeof next === 'string') && String(cur) === String(next)) return;
  if (isMap(cur) && isMap(next)) {
    for (const k of Object.keys(cur)) if (!(k in next)) doc.deleteIn([...path, k]);
    // A key the file didn't have, written only as an empty list or map, is a schema default: leave it out.
    for (const [k, v] of Object.entries(next)) {
      if (k in cur) setMinimal(doc, [...path, k], v);
      else if (!isEmpty(v)) doc.setIn([...path, k], styledLikeSiblings(doc, path, v));
    }
    return;
  }
  if (Array.isArray(cur) && Array.isArray(next)) {
    // Same items in place keep their style; a list that grows or shrinks is rewritten in the style its items had.
    if (cur.length === next.length) return next.forEach((v, i) => setMinimal(doc, [...path, i], v));
    const old = doc.getIn(path, true) as { items?: { flow?: boolean }[] } | undefined;
    const flow = !!old?.items?.[0]?.flow;
    const seq = doc.createNode(next) as { items: { flow?: boolean }[] };
    if (flow) for (const item of seq.items) if (item && typeof item === 'object') item.flow = true;
    doc.setIn(path, seq);
    return;
  }
  doc.setIn(path, next);
}

/** BAML returns null for optional fields left out; the config schemas want them absent. */
const dropNulls = (x: unknown): unknown =>
  Array.isArray(x) ? x.map(dropNulls) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).filter(([, v]) => v !== null).map(([k, v]) => [k, dropNulls(v)])) : x;

// ---- the edit run ----

export type RenderedChange = { path: string; content: string | null }; // repo-relative; null = delete

/**
 * Runs the edits on a scratch copy of the hotel and returns the file changes against the real one.
 * Throws with a plain reason if an edit can't be made (nothing is changed then).
 */
export async function renderHotelEdits(root: string, slug: string, edits: HotelEdit[], editor: Editor = baml, confirm: string[] = []): Promise<RenderedChange[]> {
  if (!ID.test(slug)) throw new Error(`Unknown hotel ${slug}`);
  const real = join(root, 'hotels', slug);
  if (!existsSync(join(real, 'hotel.yaml'))) throw new Error(`No hotel ${slug}`);
  const scratch = mkdtempSync(join(tmpdir(), 'doss-edit-'));
  try {
    // What the hotel looked like when editing started; the scratch copy is built from it, and if a file changes
    // while the model works, the edit is refused rather than writing back a version that drops that change.
    const snapshot = new Map<string, string>();
    const snap = (rel: string) => {
      for (const f of readdirSync(join(real, rel), { withFileTypes: true })) {
        const r = rel ? `${rel}/${f.name}` : f.name;
        if (f.isDirectory()) snap(r);
        else snapshot.set(r, readFileSync(join(real, r), 'utf8'));
      }
    };
    snap('');
    for (const [r, text] of snapshot) {
      mkdirSync(dirname(join(scratch, 'hotels', slug, r)), { recursive: true });
      writeFileSync(join(scratch, 'hotels', slug, r), text);
    }
    cpSync(join(root, 'hotels', '_base'), join(scratch, 'hotels', '_base'), { recursive: true });
    cpSync(join(root, 'pms'), join(scratch, 'pms'), { recursive: true });
    const dir = join(scratch, 'hotels', slug);
    const tryLoad = () => loadHotel(join(scratch, 'hotels'), slug);
    const load = () => {
      const r = tryLoad();
      if (!r.ok) throw new Error(`The hotel's config doesn't load: ${r.errors.slice(0, 3).join('; ')}`);
      return r.bundle;
    };
    for (const id of confirm) if (!topicFolder(dir, id)) throw new Error(`there's no SOP topic "${id}" to confirm.`);
    const start = tryLoad();
    const inStepBefore = new Set(start.ok ? (start.bundle.sop?.sections ?? []).filter(inStep).map((s) => s.id) : []);
    // New SOP topics get their folder first (next number, steps of 5), so new prompt/KB files in this call can name them.
    for (const e of edits) {
      if (e.kind === 'sop' && ID.test(e.target) && !topicFolder(dir, e.target)) mkdirSync(join(dir, TOPICS_DIR, `${nextTopicNumber(dir)}-${e.target}`), { recursive: true });
    }
    const ordered = [...edits].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
    for (const e of ordered) await applyEdit(dir, e, load, editor);
    // Links and stamps from the hotel as edited (if it doesn't load, the checks refuse the change anyway).
    const after = tryLoad();
    if (after.ok) relinkAndStamp(dir, after.bundle, snapshot, new Set([...edits.filter((e) => e.kind === 'sop').map((e) => e.target), ...confirm]), inStepBefore);
    // What changed against the real hotel folder.
    const changes: RenderedChange[] = [];
    const walk = (d: string, rel: string) => {
      for (const f of readdirSync(join(d, rel), { withFileTypes: true })) {
        const r = rel ? `${rel}/${f.name}` : f.name;
        if (f.isDirectory()) walk(d, r);
        else {
          const now = readFileSync(join(dir, r), 'utf8');
          const before = snapshot.get(r) ?? null;
          if (now !== before) changes.push({ path: `hotels/${slug}/${r}`, content: now });
        }
      }
    };
    walk(dir, '');
    const gone = (rel: string) => {
      for (const f of readdirSync(join(real, rel), { withFileTypes: true })) {
        const r = rel ? `${rel}/${f.name}` : f.name;
        if (f.isDirectory()) gone(r);
        else if (!existsSync(join(dir, r)) && snapshot.has(r)) changes.push({ path: `hotels/${slug}/${r}`, content: null });
      }
    };
    gone('');
    const current = (r: string) => (existsSync(join(real, r)) ? readFileSync(join(real, r), 'utf8') : null);
    const moved = changes.filter((c) => current(c.path.slice(`hotels/${slug}/`.length)) !== (snapshot.get(c.path.slice(`hotels/${slug}/`.length)) ?? null));
    if (moved.length) throw new Error(`${moved.map((c) => c.path).join(', ')} changed while this edit was being made. Read it again and redo the edit.`);
    return changes;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * Rewrites every topic's "Linked files" (so a link never goes stale), then stamps the topics DOSS confirms: ones it
 * edited or was asked to confirm, and ones that were in step and changed only in their links. A topic whose prompt
 * or KB files changed without its SOP being edited or confirmed stays unstamped, so the checks refuse the change.
 */
function relinkAndStamp(dir: string, bundle: HotelBundle, snapshot: Map<string, string>, confirmed: Set<string>, inStepBefore: Set<string>) {
  for (const s of bundle.sop?.sections ?? []) {
    const path = join(dir, s.file);
    writeFileSync(path, withLinkedFiles(readFileSync(path, 'utf8'), linkedFiles(bundle, s)));
    const folder = s.file.split('/')[1];
    const files = topicFiles(dir, folder);
    // The topic's prompt and KB files, before and now (sop.md aside).
    const prefix = `${TOPICS_DIR}/${folder}/`;
    const others = (names: string[]) => names.filter((n) => n !== SOP_FILE).sort().join('\n');
    const sameFiles = others(files.map((f) => f.name)) === others([...snapshot.keys()].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length)));
    const othersChanged = !sameFiles || files.some((f) => f.name !== SOP_FILE && snapshot.get(prefix + f.name) !== f.text);
    if (confirmed.has(s.id) || (inStepBefore.has(s.id) && !othersChanged)) writeFileSync(path, restampText(readFileSync(path, 'utf8'), stampOf(files)));
  }
}

async function applyEdit(dir: string, e: HotelEdit, load: () => HotelBundle, editor: Editor) {
  const read = (rel: string) => (existsSync(join(dir, rel)) ? readFileSync(join(dir, rel), 'utf8') : '');
  switch (e.kind) {
    case 'facts': {
      const patch = await editor.EditFacts(e.instruction, read('facts.yaml'), editContext(load()));
      let text = read('facts.yaml');
      for (const u of patch.updates) text = editTopLevel(text, u.path.split('.')[0], (doc) => setMinimal(doc, u.path.split('.'), u.value));
      for (const p of patch.removals) {
        if (!parseDocument(text).hasIn(p.split('.'))) continue; // already absent
        text = editTopLevel(text, p.split('.')[0], (doc) => doc.deleteIn(p.split('.')));
      }
      writeFileSync(join(dir, 'facts.yaml'), text);
      return;
    }
    case 'setting':
    case 'unset_setting': {
      const t = configType(e.target);
      if (!t) throw new Error(`There's no setting "${e.target}". Settings: ${CONFIG_TYPES.map((x) => x.key).join(', ')}.`);
      const doc = parseDocument(read('rules.yaml'));
      let value: unknown;
      if (e.kind === 'unset_setting') value = undefined;
      else {
        const bundle = load();
        // The setting as written in rules.yaml (not with every default filled in), so the model returns the same shape.
        const raw = doc.get(e.target, true) as { toJSON?: () => unknown } | undefined;
        const current = raw?.toJSON ? raw.toJSON() : (doc.get(e.target) ?? null);
        const js = z.toJSONSchema(t.schema as z.ZodType, { io: 'input', unrepresentable: 'any' }) as JS;
        const { src, type } = jsonSchemaToBaml(js, `Setting${e.target.replace(/(^|_)(\w)/g, (_m, _u, c: string) => c.toUpperCase())}`);
        const tb = new TypeBuilder();
        tb.addBaml(`${src}\n\ndynamic class SettingValue {\n  value ${type}\n}`);
        const out = (await editor.EditSetting(e.target, t.description, JSON.stringify(current ?? null), e.instruction, editContext(bundle), { tb })) as { value?: unknown };
        value = dropNulls(out.value);
        const parsed = RulesSchema.safeParse({ ...bundle.rules, [e.target]: value });
        if (!parsed.success) throw new Error(`The new ${e.target} setting isn't valid: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
      }
      writeFileSync(join(dir, 'rules.yaml'), editTopLevel(read('rules.yaml'), e.target, (sub) => (value === undefined ? sub.delete(e.target) : setMinimal(sub, [e.target], value))));
      return;
    }
    case 'tools': {
      const switches = await editor.EditToolSwitches(e.instruction, read('tools.yaml'), editContext(load()));
      let text = read('tools.yaml');
      for (const s of switches) {
        if (!toolRegistry.some((t) => t.name === s.tool)) throw new Error(`There's no tool "${s.tool}".`);
        text = editTopLevel(text, s.tool, (doc) => {
          const prev = (doc.get(s.tool, true) as { toJSON?: () => Record<string, unknown> } | undefined)?.toJSON?.() ?? {};
          const next: Record<string, unknown> = { ...prev, channels: s.channels };
          if (s.description) next.description = s.description;
          if (s.filler) next.filler = s.filler;
          const node = doc.createNode(next);
          (node as { flow?: boolean }).flow = true; // tools.yaml keeps one line per tool
          doc.set(s.tool, node);
        });
      }
      writeFileSync(join(dir, 'tools.yaml'), text);
      return;
    }
    case 'prompt': {
      const baseId = e.target.split('/').pop()!;
      if (isBaseSection(join(dir, '..', '_base'), baseId)) throw new Error(`"${baseId}" is a locked section shared by every hotel; ask the Dextr team.`);
      const { id, file, existing } = promptOrKbFile(dir, 'prompt', e.target);
      const before = existing ? read(file) : '';
      const out = await editor.EditPromptSection(e.instruction, before, editContext(load()));
      const body = cleanBody(out.body);
      const order = Math.max(60, Math.min(89, out.order));
      const meta: Record<string, unknown> = { id, editable: true, used_by: out.used_by, order, depends_on: dependsOn(`${out.title}\n${body}`) };
      if (out.allow_literals.length) meta.allow_literals = out.allow_literals;
      writeFileSync(join(dir, file), `${frontmatter(meta)}# ${out.title.trim()}\n\n${withNotes(body, before)}\n`);
      return;
    }
    case 'kb': {
      const { id, file, existing } = promptOrKbFile(dir, 'kb', e.target);
      const before = existing ? read(file) : '';
      const bundle = load();
      const out = await editor.EditKbTopic(e.instruction, before, editContext(bundle));
      const body = cleanBody(out.body);
      // The KB index lists topics by `order`: an edit keeps its place, a new topic goes last.
      const order = existing ? (splitFrontmatter(before).meta as { order?: unknown }).order : nextKbOrder(bundle);
      // sample and allow_literals stay as they were (an edit doesn't decide them).
      const prev = existing ? (splitFrontmatter(before).meta as { sample?: unknown }) : {};
      const allow = keptList(before, 'allow_literals');
      const meta = {
        id,
        title: out.title.trim(),
        ...(typeof order === 'number' ? { order } : {}),
        editable: true,
        ...(prev.sample === true ? { sample: true } : {}),
        depends_on: dependsOn(body),
        ...(allow.length ? { allow_literals: allow } : {}),
      };
      writeFileSync(join(dir, file), `${frontmatter(meta)}# ${out.title.trim()}\n\n${withNotes(body, before)}\n`);
      return;
    }
    case 'sop': {
      if (!ID.test(e.target)) throw new Error(`SOP topic ids are lower-case words with dashes, not "${e.target}".`);
      // A new topic's folder is made before the edits run (see renderHotelEdits), so it always exists here.
      const folder = topicFolder(dir, e.target);
      if (!folder || !TOPIC_DIR_NAME.test(folder)) throw new Error(`Bad SOP topic folder for "${e.target}"`);
      const file = `${TOPICS_DIR}/${folder}/${SOP_FILE}`;
      const before = read(file);
      const out = await editor.EditSopTopic(e.instruction, before, editContext(load()));
      // "Linked files" and the stamp are written after every edit has run (relinkAndStamp). The owner rewrote it: not a sample any more.
      const meta = { title: out.title.trim(), danny_reads: out.danny_reads, sample: false, allow_literals: keptList(before, 'allow_literals') };
      const notLiveYet = out.not_live_yet.map((x) => x.trim()).filter(Boolean);
      writeFileSync(join(dir, file), formatSopFile(meta, withNotes(sopBody(out.body), before), notLiveYet, ['- None']));
      return;
    }
    case 'delete': {
      const m = e.target.match(/^(prompt|kb|sop)\/([a-z0-9-]+)$/);
      if (!m) throw new Error(`To delete, name prompt/<id>, kb/<id> or sop/<topic> (the whole topic folder), not "${e.target}".`);
      if (m[1] === 'sop') {
        const folder = topicFolder(dir, m[2]);
        if (!folder) throw new Error(`No SOP topic "${m[2]}" in this hotel.`);
        rmSync(join(dir, TOPICS_DIR, folder), { recursive: true });
        return;
      }
      const file = topicFile(dir, m[1] as 'prompt' | 'kb', m[2]);
      if (!file) throw new Error(`No ${m[1]} file "${m[2]}" in this hotel.`);
      rmSync(join(dir, file));
      return;
    }
  }
}
