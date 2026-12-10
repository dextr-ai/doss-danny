import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { existsSync, mkdirSync, readdirSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { parse as parseYaml, stringify as toYaml } from 'yaml';
import { join } from 'node:path';
import { loadHotel } from '../hotelkit/load.js';
import { lintBundle } from '../hotelkit/lint.js';
import { toolRegistry } from '../danny/tools.js';
import { EDIT_KINDS, renderHotelEdits, type Editor } from './baml-edits.js';
import { syncPhoneAgent } from '../danny/vapi-sync.js';
import { phoneAgentNote, recordSynced, syncedFingerprint, vapiFingerprint } from './phone-sync.js';
import { discardDraft, draftChanges, draftPassed, readDraft, staleFiles } from './drafts.js';
import { draftReadTools } from './draft-tools.js';
import { dannyDbUrl, repoRoot } from '../paths.js';
import { openDb } from '../store.js';
import { approverName, codeApproval } from './policy.js';
import {
  backupFile,
  CHECKS,
  currentContent,
  deleteRepoFile,
  editRepoFile,
  listRepoFiles,
  readRepoFile,
  recentChanges,
  restoreContent,
  runCheck,
  searchRepo,
  commitUndo,
  undoLast,
  undoPlan,
  unifiedDiff,
  writeKind,
  writeRepoFile,
  type CheckName,
} from './repo.js';

// DOSS's core tools: changing the stack's files. Everything DOSS reads about hotels, the PMS, calls and
// the stack itself comes from the MCP servers in mcp.json. DOSS changes hotel config, prompt sections, KB
// and backend code directly in the local repo. Every change is backed up (undo_change), hotel edits
// that would break a valid hotel are reverted automatically, and code changes are checked with run_checks.
// It may read Danny's operational data; Danny never depends on DOSS.

const root = () => repoRoot();

// Who approves code (DOSS_CODE_APPROVAL), named in refusals and in apply_code_change's description.
const APPROVER = approverName(codeApproval());

const repoPath = z.string().describe('Path relative to the repo root, e.g. hotels/resnexus-19175/topics/20-pets/kb.md or src/danny/tools.ts');

/** Load + lint a hotel. */
export function hotelReport(dir: string, hotel: string) {
  const r = loadHotel(join(dir, 'hotels'), hotel);
  if (!r.ok) return { hotel, valid: false, errors: r.errors, warnings: [] as string[] };
  const issues = lintBundle(r.bundle, toolRegistry);
  return {
    hotel,
    valid: !issues.some((i) => i.level === 'error'),
    errors: issues.filter((i) => i.level === 'error').map((i) => `${i.file}: ${i.message}`),
    warnings: issues.filter((i) => i.level === 'warning').map((i) => `${i.file}: ${i.message}`),
  };
}
const hotelOf = (path: string) => path.match(/^hotels\/([a-z0-9-]+)\//)?.[1];

/** The pms block of a hotel.yaml text (null if missing or unparsable). */
function pmsBlock(text: string | null): string | null {
  if (text === null) return null;
  try {
    return JSON.stringify((parseYaml(text) as { pms?: unknown })?.pms ?? null);
  } catch {
    return null;
  }
}
const PMS_GATE =
  'hotel.yaml’s pms block (provider, business_id, write_enabled) decides which property gets real reservations, and a new hotel.yaml creates one. Put this change in an apply_code_change batch so a person approves it.';

/**
 * Applies one file change in the live repo: backs up the old version, and if the change breaks a hotel
 * that was valid before, puts the file back and reports why. Danny reads hotels/ on every call, so a
 * broken config never reaches it.
 */
type Change = { path: string; run: () => { rel: string } };

/**
 * Applies changes to one hotel's files as a unit: backs up the old versions, and if the result adds any problem
 * the hotel didn't have (including an SOP topic out of step with its files), puts every file back and reports
 * why. Danny reads hotels/ on every call, so a broken or half-made change never stays. (update_hotel's edits come
 * with their SOP topics' links and stamps already written: renderHotelEdits.)
 */
function applyHotelChanges(changes: Change[], opts: { backup: boolean } = { backup: true }) {
  const code = changes.find((c) => writeKind(c.path) === 'code');
  if (code) return { applied: false, reason: `${code.path} is code or system config: put it in an apply_code_change batch, which ${APPROVER} approves.` };
  const hotels = [...new Set(changes.map((c) => hotelOf(c.path)))];
  if (hotels.length !== 1 || !hotels[0]) return { applied: false, reason: 'One change applies to one hotel’s files (hotels/<slug>/...).' };
  const hotel = hotels[0];
  const dir = root();
  if (!existsSync(join(dir, 'hotels', hotel, 'hotel.yaml'))) return { applied: false, reason: `There's no hotel ${hotel}. New hotels are set up with apply_code_change, which ${APPROVER} approves.` };
  const errorsBefore = new Set(hotelReport(dir, hotel).errors);
  const vapiBefore = vapiFingerprint(dir, hotel);

  const done: { rel: string; before: string | null }[] = [];
  const dirsBefore = new Set(listDirs(join(dir, 'hotels', hotel)));
  const putBack = () => {
    for (const d of [...done].reverse()) restoreContent(dir, d.rel, d.before);
    for (const d of listDirs(join(dir, 'hotels', hotel)).reverse()) if (!dirsBefore.has(d)) rmEmptyDir(d);
  };
  try {
    for (const c of changes) {
      const before = currentContent(dir, c.path);
      done.push({ rel: c.run().rel, before });
    }
    // A deleted topic leaves an empty folder; it would read as a topic without its sop.md.
    for (const d of listDirs(join(dir, 'hotels', hotel)).reverse()) rmEmptyDir(d);
  } catch (e) {
    putBack();
    return { applied: false, reason: `Nothing was changed: ${(e as Error).message}` };
  }
  const firstBefore = new Map<string, string | null>();
  for (const d of done) if (!firstBefore.has(d.rel)) firstBefore.set(d.rel, d.before);
  for (const [rel, before] of firstBefore) {
    if (/\/hotel\.yaml$/.test(rel) && (before === null || pmsBlock(before) !== pmsBlock(currentContent(dir, rel)))) {
      putBack();
      return { applied: false, reason: PMS_GATE };
    }
  }
  const report = hotelReport(dir, hotel);
  const newErrors = report.errors.filter((e) => !errorsBefore.has(e));
  if (newErrors.length) {
    putBack();
    return { applied: false, reason: 'This change would break the hotel or leave its SOP out of step with the agents, so nothing was changed. Fix these and try again.', errors: newErrors };
  }
  const batch = firstBefore.size > 1 ? randomUUID().slice(0, 8) : undefined;
  if (opts.backup) for (const [rel, before] of firstBefore) backupFile(dir, rel, before, batch);
  const phone_agent = phoneAgentNote(hotel, { before: vapiBefore, after: vapiFingerprint(dir, hotel), synced: syncedFingerprint(dir, hotel) });
  return {
    applied: true,
    files: [...firstBefore.keys()],
    diff: [...firstBefore].map(([rel, before]) => unifiedDiff(rel, before, currentContent(dir, rel))).join('\n'),
    validation: report,
    phone_agent,
  };
}

/** Folders under a directory, parents first. */
function listDirs(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).flatMap((e) => [join(dir, e.name), ...listDirs(join(dir, e.name))]);
}
const rmEmptyDir = (d: string) => {
  try {
    if (!readdirSync(d).length) rmdirSync(d);
  } catch {
    // already gone
  }
};

/** The BAML editor update_hotel uses; tests swap in a fake. */
let hotelEditor: Editor | null = null;
export const setHotelEditor = (e: Editor | null) => {
  hotelEditor = e;
};
/** The editor in use (undefined: the real BAML functions). */
export const currentHotelEditor = () => hotelEditor ?? undefined;


const CodeOp = z.discriminatedUnion('op', [
  z.object({ op: z.literal('write'), path: repoPath, content: z.string() }),
  z.object({ op: z.literal('edit'), path: repoPath, find: z.string(), replace: z.string() }),
  z.object({ op: z.literal('delete'), path: repoPath }),
]);

/** Applies a batch of code edits all-or-nothing: if any fails, every file goes back as it was. */
/** Removes a folder tree if it holds no files (left behind by a change that was put back). */
function removeEmptyDirs(abs: string): boolean {
  if (!existsSync(abs)) return true;
  const empty = readdirSync(abs, { withFileTypes: true }).every((e) => e.isDirectory() && removeEmptyDirs(join(abs, e.name)));
  if (empty) rmSync(abs, { recursive: true, force: true });
  return empty;
}

/**
 * Writes code-or-config ops all-or-nothing. With `check`, runs it after writing: an error puts every file back.
 * Only a batch that stays is logged for undo.
 */
function applyCodeBatch(changes: z.infer<typeof CodeOp>[], check?: () => string[]) {
  const dir = root();
  const done: { rel: string; before: string | null }[] = [];
  try {
    for (const c of changes) {
      const before = currentContent(dir, c.path);
      const { rel } = c.op === 'write' ? writeRepoFile(dir, c.path, c.content) : c.op === 'edit' ? editRepoFile(dir, c.path, c.find, c.replace) : deleteRepoFile(dir, c.path);
      done.push({ rel, before });
    }
  } catch (e) {
    for (const d of done.reverse()) restoreContent(dir, d.rel, d.before);
    return { applied: false, reason: `Nothing was changed: ${(e as Error).message}` };
  }
  const errors = check?.() ?? [];
  if (errors.length) {
    for (const d of [...done].reverse()) restoreContent(dir, d.rel, d.before);
    return { applied: false, reason: 'This would break the hotel, so nothing was changed.', errors };
  }
  for (const d of done) backupFile(dir, d.rel, d.before);
  return {
    applied: true,
    files: done.map((d) => d.rel),
    diff: done.map((d) => unifiedDiff(d.rel, d.before, currentContent(dir, d.rel))).join('\n'),
    next: 'Run run_checks now. Running servers reload changed code. If checks fail, fix them in another batch or undo_change the files.',
  };
}

/** Renders a batch of typed edits (BAML) and applies them with the hotel checks; nothing changes if they fail. */
async function applyEdits(hotel: string, edits: { kind: (typeof EDIT_KINDS)[number]; target: string; instruction: string }[], confirm: string[]) {
  const dir = root();
  let rendered;
  try {
    rendered = await renderHotelEdits(dir, hotel, edits, hotelEditor ?? undefined, confirm);
  } catch (e) {
    return { applied: false as const, reason: `Nothing was changed: ${(e as Error).message}` };
  }
  const changes = rendered.map((c) => ({ path: c.path, run: () => (c.content === null ? deleteRepoFile(dir, c.path) : writeRepoFile(dir, c.path, c.content)) }));
  if (!changes.length) return { applied: false as const, reason: 'Nothing to change: the edits left every file as it was.' };
  return applyHotelChanges(changes);
}

/** Reading the live repo (no secrets, data or dependencies). DOSS and the reviewer subagent have these. */
export const repoReadTools = {
  list_files: createTool({
    id: 'list_files',
    description: 'List files in the repo under a folder, e.g. "src/danny", "hotels/resnexus-19175". Secrets, data and dependencies are never listed.',
    inputSchema: z.object({ dir: z.string().default('.') }),
    execute: async ({ dir }) => ({ files: listRepoFiles(root(), dir) }),
  }),

  read_file: createTool({
    id: 'read_file',
    description: 'Read a file from the repo.',
    inputSchema: z.object({ path: repoPath }),
    execute: async ({ path }) => ({ path, content: readRepoFile(root(), path) }),
  }),

  search_files: createTool({
    id: 'search_files',
    description: 'Search file contents with a regular expression (grep). Returns path:line:text matches.',
    inputSchema: z.object({ pattern: z.string(), dir: z.string().default('.') }),
    execute: async ({ pattern, dir }) => ({ matches: await searchRepo(root(), pattern, dir) }),
  }),
};

/**
 * The one write to a hotel's config. DOSS doesn't call it itself: the hotel editors propose edits and
 * apply_change (proposals.ts) applies a change's whole proposal set with one call to it.
 */
export const hotelWriteTools = {
  update_hotel: createTool({
    id: 'update_hotel',
    description:
      'The only way to change a hotel’s configuration: its SOP topics, prompt sections, KB topics, facts, settings (rules.yaml) and tool switches. Each SOP topic is a folder, hotels/<slug>/topics/NN-<topic>/, holding its sop.md and the prompt sections (prompt.md, prompt-<id>.md) and KB topics (kb.md, kb-<id>.md) that come from it. Give one or more edits, each a kind, a target and a plain-language instruction; each is made by a typed editing model and written into the file for you (frontmatter, YAML and depends_on are handled). SOP text never types a value: it uses {{facts.x}}, or shows a whole setting with {{explain.<setting>}} (each setting in exactly one topic); a value that doesn’t exist yet is added with a facts edit in the same call. Every topic’s "Linked files" section is written for you. They are applied together, all or nothing, and validated at the end: if the checks fail, nothing changes and the errors say why. Every SOP topic edited is confirmed; list in `confirm` any other topic whose prompt or KB files you changed and whose text is still right (facts and settings changes need no confirm). Returns the diff, validation and whether Danny needs a Vapi sync.',
    inputSchema: z
      .object({
        hotel: z.string().regex(/^[a-z0-9-]+$/).describe('Hotel folder name, e.g. resnexus-19175'),
        summary: z.string().describe('What changes for guests, in one or two plain sentences'),
        edits: z
          .array(
            z.object({
              kind: z.enum(EDIT_KINDS).describe('facts | setting | unset_setting | tools | prompt | kb | sop | delete'),
              target: z
                .string()
                .describe(
                  'setting key (e.g. cancellation); SOP topic id (e.g. pets; a new id creates the topic folder); an existing prompt section or KB topic by id (e.g. pets), a new one as <topic>/<id> (e.g. amenities/sauna); for delete prompt/<id>, kb/<id>, or sop/<topic> (the whole topic folder); facts and tools: "facts" / "tools"',
                ),
              instruction: z.string().default('').describe('What to change, in plain words, with the exact values the owner gave'),
            }),
          )
          .max(15)
          .default([]),
        confirm: z.array(z.string().regex(/^[a-z0-9-]+$/)).default([]).describe('Ids of SOP topics whose prompt or KB files this change edits and whose text is still right'),
      })
      .refine((a) => a.edits.length + a.confirm.length > 0, { message: 'Give at least one edit or confirm' }),
    execute: async ({ hotel, edits, confirm }) => {
      const first = await applyEdits(hotel, edits, confirm);
      if (first.applied || !('errors' in first) || !first.errors?.length || !edits.length) return first;
      // Refused by the checks: make the edits once more with the checker's findings, so most refusals fix themselves.
      const feedback = `\n\nThe previous attempt was refused by the checks: ${first.errors.join(' | ')}. Fix these while keeping the change the owner asked for.`;
      const second = await applyEdits(hotel, edits.map((e) => ({ ...e, instruction: `${e.instruction}${feedback}` })), confirm);
      if (second.applied) return { ...second, note: 'The first attempt was refused by the checks and was corrected automatically.' };
      return 'errors' in second ? second : first; // the retry couldn't even be made: report the original refusal
    },
  }),

};

/** DOSS's own tools: reads, undo, the Dextr team, and the steps a person approves (code, phone sync, skills). */
export const dossTools = {
  ...repoReadTools,

  // The coder subagent writes drafts (draft-tools.ts); DOSS reads them to show the owner, and applies them with approval.
  read_draft_file: draftReadTools.read_draft_file,

  discard_draft: createTool({
    id: 'discard_draft',
    description: 'Throw a draft away (e.g. the owner changed their mind).',
    inputSchema: z.object({ draft_id: z.string() }),
    execute: async ({ draft_id }) => {
      discardDraft(root(), draft_id);
      return { discarded: draft_id };
    },
  }),

  apply_code_change: createTool({
    id: 'apply_code_change',
    description:
      `Put a code change live, after ${APPROVER} approves it. Code: pass the draft_id of a draft whose checks all passed (the coder subagent builds it, the reviewer reviews it); it is applied exactly as drafted, all-or-nothing, and the draft is removed. Also for a hotel.yaml pms block or a new hotel: pass those hotel-file changes directly. Then run_checks.`,
    inputSchema: z
      .object({
        summary: z.string().describe('One or two sentences for the approver: what this changes and why'),
        draft_id: z.string().optional().describe('A draft whose checks passed'),
        changes: z.array(CodeOp).min(1).max(30).optional().describe('Only for hotel.yaml pms blocks or a new hotel'),
      })
      .refine((a) => !!a.draft_id !== !!a.changes, { message: 'Pass either draft_id (code) or changes (hotel.yaml pms / new hotel), not both' }),
    requireApproval: true,
    execute: async ({ draft_id, changes }) => {
      const dir = root();
      if (changes) {
        const code = changes.find((c) => writeKind(c.path) === 'code');
        if (code) return { applied: false, reason: `${code.path} is code: have the coder subagent build it in a draft first, then apply the draft.` };
        // Only what update_hotel can't do: an existing hotel's hotel.yaml, or the files of a new hotel.
        const hotels = [...new Set(changes.map((c) => hotelOf(c.path)))];
        if (hotels.length !== 1 || !hotels[0]) return { applied: false, reason: 'One batch changes one hotel’s files (hotels/<slug>/...).' };
        const hotel = hotels[0];
        const isNew = !existsSync(join(dir, 'hotels', hotel, 'hotel.yaml'));
        const other = isNew ? undefined : changes.find((c) => c.path.replace(/^\.\//, '') !== `hotels/${hotel}/hotel.yaml`);
        if (other) return { applied: false, reason: `${other.path}: change it with update_hotel, which keeps the SOP and the agents in step. Here only hotel.yaml (or a new hotel) is allowed.` };
        const before = isNew ? [] : hotelReport(dir, hotel).errors;
        const result = applyCodeBatch(changes, () => hotelReport(dir, hotel).errors.filter((e) => !before.includes(e)));
        if (!result.applied && isNew) removeEmptyDirs(join(dir, 'hotels', hotel));
        return result;
      }
      const draft = readDraft(dir, draft_id!);
      if (!draftPassed(draft)) return { applied: false, reason: 'This draft’s latest version hasn’t passed its checks. Have the coder fix it in the draft first.' };
      const stale = staleFiles(dir, draft);
      if (stale.length) return { applied: false, reason: `These files changed in the repo since the draft started, so applying would overwrite those changes: ${stale.join(', ')}. Start a new draft.` };
      const { ops } = draftChanges(dir, draft);
      if (!ops.length) return { applied: false, reason: 'The draft has no changes against the repo.' };
      const result = applyCodeBatch(ops);
      if (result.applied) discardDraft(dir, draft.id);
      return result;
    },
  }),

  undo_change: createTool({
    id: 'undo_change',
    description:
      'Undo your most recent change to a hotel file. If that file was changed together with others (one update_hotel call: an SOP topic and its config), all of them go back together, so the SOP and the agents stay in step. Validated like any hotel change. Call again to step further back. For code, use undo_code_change.',
    inputSchema: z.object({ path: repoPath }),
    execute: async ({ path }) => {
      if (writeKind(path) === 'code') return { applied: false, reason: `${path} is code: use undo_code_change, which a person approves.` };
      let steps;
      try {
        steps = undoPlan(root(), path);
      } catch (e) {
        return { applied: false, reason: (e as Error).message };
      }
      const result = applyHotelChanges(
        steps.map((st) => ({ path: st.rel, run: () => restoreContent(root(), st.rel, st.content) })),
        { backup: false }, // the old versions carry their own fingerprints
      );
      if (result.applied) commitUndo(root(), steps); // only now is the change gone from the history
      return result;
    },
  }),

  sync_phone_agent: createTool({
    id: 'sync_phone_agent',
    description:
      'Push a hotel’s phone agent (Danny’s compiled voice prompt, tool list and voice) to Vapi, so live calls use the latest config. Needed after a change whose result says phone_agent needs a sync. A person approves it; the previous Vapi config is backed up.',
    inputSchema: z.object({ hotel: z.string().regex(/^[a-z0-9-]+$/), dry_run: z.boolean().default(false).describe('true: only show what would be sent') }),
    requireApproval: true,
    execute: async ({ hotel, dry_run }) => {
      try {
        const r = await syncPhoneAgent(hotel, { dryRun: dry_run });
        if (r.action === 'dry_run') {
          const a = r.assistant as { model?: { tools?: { function?: { name?: string } }[]; messages?: { content?: string }[] } };
          return { synced: false, dry_run: true, tools: a.model?.tools?.map((t) => t.function?.name), prompt_chars: a.model?.messages?.[0]?.content?.length };
        }
        recordSynced(root(), hotel); // phone calls now use this; later changes compare against it
        return { synced: true, ...r };
      } catch (e) {
        return { synced: false, reason: (e as Error).message };
      }
    },
  }),

  undo_code_change: createTool({
    id: 'undo_code_change',
    description: 'Undo your most recent change to a code or system file (src/, test/, pms/, doss-skills/…). A person approves it, because running servers load this code. Then run_checks.',
    inputSchema: z.object({ path: repoPath, reason: z.string().describe('Why, for the approver') }),
    requireApproval: true,
    execute: async ({ path }) =>
      writeKind(path) === 'code' ? undoLast(root(), path) : { applied: false, reason: `${path} is a hotel file: use undo_change.` },
  }),

  request_dextr_team: createTool({
    id: 'request_dextr_team',
    description:
      'File a request for the Dextr team: something you can’t do or that needs a person (a new integration, all-guest data ResNexus doesn’t give us, an approval to chase). Returns its number; tell the owner it has been filed. Never say something was passed to the team without filing it.',
    inputSchema: z.object({
      hotel: z.string().regex(/^[a-z0-9-]+$/).optional(),
      summary: z.string().describe('One line: what is needed'),
      details: z.string().describe('What the owner asked, what you found, what is blocked'),
      requester: z.string().optional().describe('Who asked (owner or staff name)'),
    }),
    execute: async ({ hotel, summary, details, requester }) => {
      const db = await openDb(dannyDbUrl());
      const r = await db.execute({ sql: `INSERT INTO tickets (hotel, requester, summary, notes) VALUES (?,?,?,?)`, args: [hotel ?? null, requester ?? null, summary, JSON.stringify([{ at: new Date().toISOString(), text: details }])] });
      return { filed: true, request_id: Number(r.lastInsertRowid) };
    },
  }),

  list_dextr_requests: createTool({
    id: 'list_dextr_requests',
    description: 'Requests filed for the Dextr team, newest first, with their status (open, resolved, unresolved, escalated).',
    inputSchema: z.object({ hotel: z.string().regex(/^[a-z0-9-]+$/).optional(), status: z.enum(['open', 'resolved', 'unresolved', 'escalated']).optional() }),
    execute: async ({ hotel, status }) => {
      const db = await openDb(dannyDbUrl());
      const r = await db.execute({ sql: `SELECT id, created_at, hotel, requester, summary, status FROM tickets WHERE (? IS NULL OR hotel = ?) AND (? IS NULL OR status = ?) ORDER BY id DESC LIMIT 50`, args: [hotel ?? null, hotel ?? null, status ?? null, status ?? null] });
      return { requests: r.rows };
    },
  }),

  recent_changes: createTool({
    id: 'recent_changes',
    description: 'Files you changed recently, newest first. Use it to summarise what you did or to find what to undo.',
    inputSchema: z.object({}),
    execute: async () => ({ changes: recentChanges(root()) }),
  }),

  run_checks: createTool({
    id: 'run_checks',
    description: `Run the project checks: ${Object.keys(CHECKS).join(', ')} (lint_hotels = the prompt/KB/config linter). Run them after any code change and before saying you're done; fix failures with another apply_code_change, or undo_code_change.`,
    inputSchema: z.object({ checks: z.array(z.enum(Object.keys(CHECKS) as [CheckName, ...CheckName[]])).optional() }),
    execute: async ({ checks }) => {
      const results = [];
      for (const name of checks ?? (Object.keys(CHECKS) as CheckName[])) results.push(await runCheck(root(), name));
      return { all_passed: results.every((r) => r.ok), results };
    },
  }),

  // ---- self-improvement ----
  save_skill: createTool({
    id: 'save_skill',
    description: 'Save steps the team taught you as a reusable skill, so you follow them next time. Use a short kebab-case name. Needs human approval.',
    inputSchema: z.object({
      name: z.string().regex(/^[a-z0-9-]+$/),
      description: z.string().describe('One line: when to use this skill'),
      instructions: z.string().describe('The steps, in markdown'),
    }),
    requireApproval: true, // a saved skill changes DOSS's future behaviour
    execute: async ({ name, description, instructions }) => {
      if (existsSync(join(root(), 'doss-skills', 'builtin', name))) return { saved: false, reason: `"${name}" is a built-in skill; pick another name.` };
      const dir = join(root(), 'doss-skills', 'learned', name);
      mkdirSync(dir, { recursive: true });
      const frontmatter = toYaml({ name, description: description.replace(/\s+/g, ' ').trim() }).trim();
      writeFileSync(join(dir, 'SKILL.md'), `---\n${frontmatter}\n---\n\n${instructions.trim()}\n`);
      return { saved: `doss-skills/learned/${name}/SKILL.md` };
    },
  }),
};
