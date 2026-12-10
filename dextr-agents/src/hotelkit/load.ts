import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, basename, dirname, relative } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { z } from 'zod';
import {
  CapabilitiesSchema,
  HotelSchema,
  KbMetaSchema,
  RulesSchema,
  SectionMetaSchema,
  ToolsConfigSchema,
  type HotelBundle,
  type KbSection,
  type Section,
} from './schema.js';
import { findMissingRefs } from './prompt.js';
import { readSop, topicDirs, TOPICS_DIR, type SopDoc } from './sop.js';

// Reads hotel folders in the Hotel_reference_prompt (meta-prompter) layout:
//   hotels/_base/prompt/*.md, hotels/_base/kb/*.md         locked sections shared by every hotel
//   hotels/<slug>/{hotel,facts,rules,tools}.yaml           settings, values, enforced rules, tool switches
//   hotels/<slug>/topics/NN-<topic>/sop.md                 the source of truth: how the hotel runs, in the owner's words
//   hotels/<slug>/topics/NN-<topic>/prompt.md, prompt-<id>.md   the topic's prompt sections (YAML frontmatter)
//   hotels/<slug>/topics/NN-<topic>/kb.md, kb-<id>.md           the topic's KB topics (YAML frontmatter)
//   pms/<provider>/capabilities.yaml                       what the PMS integration can do
// A topic file's id is its frontmatter id: the topic's own id for prompt.md / kb.md, else the name after "prompt-" / "kb-".

export const BASE_DIR = '_base';

/** Splits "---\nyaml\n---\nbody" into frontmatter and body. */
export function splitFrontmatter(raw: string): { meta: unknown; body: string } {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  return m ? { meta: parseYaml(m[1]) ?? {}, body: m[2].trim() } : { meta: {}, body: raw.trim() };
}

type Parsed<T> = { items: T[]; errors: string[] };

function readMarkdownDir<S extends z.ZodType>(dir: string, schema: S, locked: boolean, root: string): Parsed<z.infer<S> & { file: string; body: string; locked: boolean }> {
  const out: Parsed<z.infer<S> & { file: string; body: string; locked: boolean }> = { items: [], errors: [] };
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.md')).sort()) {
    const file = relative(root, join(dir, f));
    try {
      const { meta, body } = splitFrontmatter(readFileSync(join(dir, f), 'utf8'));
      const parsed = schema.safeParse(meta);
      if (!parsed.success) {
        out.errors.push(...parsed.error.issues.map((i) => `${file} frontmatter ${i.path.join('.')}: ${i.message}`));
        continue;
      }
      const data = parsed.data as z.infer<S> & { id: string; editable: boolean };
      if (data.id !== basename(f, '.md').replace(/^\d+-/, '')) out.errors.push(`${file}: id "${data.id}" must match the file name (optionally with a number prefix)`);
      out.items.push({ ...data, editable: locked ? false : data.editable, file, body, locked });
    } catch (e) {
      out.errors.push(`${file}: ${(e as Error).message.split('\n')[0]}`);
    }
  }
  return out;
}

/** A topic folder's file name -> what it is: kind and the id it must carry (null: not a prompt or KB file). */
export function topicFileId(folder: string, name: string): { kind: 'prompt' | 'kb'; id: string } | null {
  const m = name.match(/^(prompt|kb)(?:-([a-z0-9-]+))?\.md$/);
  return m ? { kind: m[1] as 'prompt' | 'kb', id: m[2] ?? folder.replace(/^\d+-/, '') } : null;
}

/** The file name for a prompt or KB file with this id in a topic folder. */
export const topicFileName = (folder: string, kind: 'prompt' | 'kb', id: string) => (id === folder.replace(/^\d+-/, '') ? `${kind}.md` : `${kind}-${id}.md`);

/** A hotel's prompt sections and KB topics, read from its topic folders (file paths relative to the hotel folder). */
function readTopicFiles(dir: string) {
  type Item<S extends z.ZodType> = z.infer<S> & { file: string; body: string; locked: boolean };
  const prompt: Item<typeof SectionMetaSchema>[] = [];
  const kb: Item<typeof KbMetaSchema>[] = [];
  const errors: string[] = [];
  for (const folder of topicDirs(dir)) {
    for (const name of readdirSync(join(dir, TOPICS_DIR, folder)).filter((f) => !f.startsWith('.')).sort()) {
      const file = `${TOPICS_DIR}/${folder}/${name}`;
      if (name === 'sop.md') continue;
      const what = topicFileId(folder, name);
      if (!what) {
        errors.push(`${file}: a topic folder holds sop.md, prompt.md / prompt-<id>.md and kb.md / kb-<id>.md only`);
        continue;
      }
      const schema = what.kind === 'prompt' ? SectionMetaSchema : KbMetaSchema;
      try {
        const { meta, body } = splitFrontmatter(readFileSync(join(dir, file), 'utf8'));
        const parsed = schema.safeParse(meta);
        if (!parsed.success) {
          errors.push(...parsed.error.issues.map((i) => `${file} frontmatter ${i.path.join('.')}: ${i.message}`));
          continue;
        }
        if (parsed.data.id !== what.id) errors.push(`${file}: id "${parsed.data.id}" must match the file name (${topicFileName(folder, what.kind, parsed.data.id)})`);
        const item = { ...parsed.data, file, body, locked: false };
        if (what.kind === 'prompt') prompt.push(item as Item<typeof SectionMetaSchema>);
        else kb.push(item as Item<typeof KbMetaSchema>);
      } catch (e) {
        errors.push(`${file}: ${(e as Error).message.split('\n')[0]}`);
      }
    }
  }
  // KB topics keep their own `order` (the KB index Danny reads lists them in it); ones without come last.
  kb.sort((x, y) => (x.order ?? Number.MAX_SAFE_INTEGER) - (y.order ?? Number.MAX_SAFE_INTEGER));
  return { prompt, kb, errors };
}

// Folders of the old layout: their files would be silently ignored, so they're an error until moved.
const OLD_DIRS = ['prompt', 'kb', 'sop'];

const readYaml = (path: string): unknown => (existsSync(path) ? (parseYaml(readFileSync(path, 'utf8')) ?? {}) : {});

export function listHotels(hotelsDir: string): string[] {
  return readdirSync(hotelsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('_') && !d.name.startsWith('.'))
    .map((d) => d.name)
    .sort();
}

export type LoadResult = { ok: true; bundle: HotelBundle } | { ok: false; errors: string[] };

/** Reads and validates hotels/<slug>/ plus the locked hotels/_base/ layer and the PMS capabilities. */
export function loadHotel(hotelsDir: string, slug: string): LoadResult {
  const dir = join(hotelsDir, slug);
  if (!existsSync(dir)) return { ok: false, errors: [`hotel folder not found: ${slug}`] };
  const root = dirname(hotelsDir);
  const errors: string[] = [];

  // A YAML syntax error is reported like any other validation error, never thrown.
  const read = (file: string): unknown => {
    try {
      return readYaml(join(dir, file));
    } catch (e) {
      errors.push(`${file}: ${(e as Error).message.split('\n')[0]}`);
      return {};
    }
  };
  const issues = (file: string, e: z.ZodError) => e.issues.map((i) => `${file} ${i.path.join('.')}: ${i.message}`);

  const hotel = HotelSchema.safeParse(read('hotel.yaml'));
  if (!hotel.success) errors.push(...issues('hotel.yaml', hotel.error));
  const rawRules = read('rules.yaml');
  const rules = RulesSchema.safeParse(rawRules);
  if (!rules.success) errors.push(...issues('rules.yaml', rules.error));
  // Required: without it Danny would have no tools at all.
  if (!existsSync(join(dir, 'tools.yaml'))) errors.push('tools.yaml is missing (it lists which tools are on per channel)');
  const tools = ToolsConfigSchema.safeParse(read('tools.yaml'));
  if (!tools.success) errors.push(...issues('tools.yaml', tools.error));
  const facts = read('facts.yaml');
  if (typeof facts !== 'object' || facts === null || Array.isArray(facts)) errors.push('facts.yaml must be a mapping');
  if (hotel.success && hotel.data.slug !== slug) errors.push(`hotel.yaml slug "${hotel.data.slug}" must match folder "${slug}"`);

  let capabilities = null;
  if (hotel.success) {
    const capFile = join(root, 'pms', hotel.data.pms.provider, 'capabilities.yaml');
    const cap = CapabilitiesSchema.safeParse(existsSync(capFile) ? readYaml(capFile) : null);
    if (cap.success) capabilities = cap.data;
    else errors.push(`pms/${hotel.data.pms.provider}/capabilities.yaml missing or invalid`);
  }

  const baseSections = readMarkdownDir(join(hotelsDir, BASE_DIR, 'prompt'), SectionMetaSchema, true, hotelsDir);
  const baseKb = readMarkdownDir(join(hotelsDir, BASE_DIR, 'kb'), KbMetaSchema, true, hotelsDir);
  const topics = readTopicFiles(dir);
  errors.push(...baseSections.errors, ...baseKb.errors, ...topics.errors);
  for (const old of OLD_DIRS.filter((d) => existsSync(join(dir, d)))) errors.push(`${old}/: hotel prompt sections, KB topics and SOP topics now live in ${TOPICS_DIR}/NN-<topic>/`);
  // The SOP is checked by the linter; problems in it never stop Danny from loading the hotel.
  const sop: SopDoc | null = existsSync(join(dir, TOPICS_DIR)) ? readSop(dir) : null;

  const sections: Section[] = [...baseSections.items, ...topics.prompt];
  const kb: KbSection[] = [...topics.kb, ...baseKb.items];
  for (const [kind, list] of [['section', sections], ['KB topic', kb]] as const) {
    const seen = new Set<string>();
    for (const s of list) {
      if (seen.has(s.id)) errors.push(`${s.file}: duplicate ${kind} id "${s.id}" (hotel files can't replace base ones)`);
      seen.add(s.id);
    }
  }

  if (errors.length || !hotel.success || !rules.success || !tools.success || !capabilities) return { ok: false, errors };

  const bundle: HotelBundle = {
    hotel: hotel.data,
    rules: rules.data,
    facts: facts as Record<string, unknown>,
    tools: tools.data,
    capabilities,
    sections,
    kb,
    sop,
  };
  const missing = findMissingRefs(bundle);
  if (missing.length) return { ok: false, errors: missing.map((m) => `${m.file}: unknown value {{${m.ref}}}`) };
  return { ok: true, bundle };
}

/** Like loadHotel but throws, for runtime code that can't continue without config. */
export function loadHotelOrThrow(hotelsDir: string, slug: string): HotelBundle {
  const r = loadHotel(hotelsDir, slug);
  if (!r.ok) throw new Error(`Invalid hotel config "${slug}":\n- ${r.errors.join('\n- ')}`);
  return r.bundle;
}

/**
 * Best-effort read of vapi.assistant_id from hotel.yaml, without validating anything else.
 * Lets Danny still answer calls (unpersonalised) when a bad config change breaks the full bundle.
 */
export function rawAssistantId(hotelsDir: string, slug: string): string | undefined {
  try {
    const raw = readYaml(join(hotelsDir, slug, 'hotel.yaml')) as { vapi?: { assistant_id?: unknown } };
    return typeof raw?.vapi?.assistant_id === 'string' ? raw.vapi.assistant_id : undefined;
  } catch {
    return undefined;
  }
}
