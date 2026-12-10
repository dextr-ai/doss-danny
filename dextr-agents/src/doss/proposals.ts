import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { repoRoot } from '../paths.js';
import { EDIT_KINDS, renderHotelEdits, type HotelEdit } from './baml-edits.js';
import { currentContent, unifiedDiff } from './repo.js';
import { currentHotelEditor, hotelReport, hotelWriteTools } from './tools.js';

// A hotel change in two stages (see the plan's "Why the editors propose and don't apply"): each hotel editor
// proposes its own kind of edits into the change's proposal set (.doss/proposals/<change_id>.json), previewing
// the whole set on a scratch copy; then apply_change applies the set with one update_hotel call, all or nothing.
// Proposing never writes hotels/: an in-between state (an SOP that uses a fact nobody has added yet) would fail
// the checks, so only the complete set goes live.

type EditKind = (typeof EDIT_KINDS)[number];

/** The four hotel editors and the edit kinds each may propose. */
export const EDITOR_KINDS = {
  'sop-editor': ['sop'],
  'settings-editor': ['setting', 'unset_setting', 'facts', 'tools'],
  'prompt-editor': ['prompt'],
  'kb-editor': ['kb'],
} as const satisfies Record<string, readonly EditKind[]>;
export type EditorName = keyof typeof EDITOR_KINDS;
export const EDITOR_NAMES = Object.keys(EDITOR_KINDS) as EditorName[];

/** The editor an edit belongs to: by kind, and for a delete by what it deletes (prompt/<id>, kb/<id>, sop/<topic>). */
export function ownerOf(e: { kind: EditKind; target: string }): EditorName | undefined {
  const kind = e.kind === 'delete' ? e.target.split('/')[0] : e.kind;
  return EDITOR_NAMES.find((n) => (EDITOR_KINDS[n] as readonly string[]).includes(kind));
}

export type Proposal = { edits: HotelEdit[]; confirm: string[]; at: string };
export type ProposalSet = { change_id: string; hotel: string; proposals: Partial<Record<EditorName, Proposal>> };

export const CHANGE_ID = /^[a-z0-9][a-z0-9-]{0,59}$/;
const setFile = (root: string, id: string) => {
  if (!CHANGE_ID.test(id)) throw new Error(`A change id is lower-case words with dashes (e.g. lakeside-sauna), not "${id}".`);
  return join(root, '.doss', 'proposals', `${id}.json`);
};

export function readProposalSet(root: string, id: string): ProposalSet | null {
  const f = setFile(root, id);
  return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as ProposalSet) : null;
}
export function writeProposalSet(root: string, set: ProposalSet): void {
  const f = setFile(root, set.change_id);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, JSON.stringify(set, null, 1));
}
export const removeProposalSet = (root: string, id: string) => rmSync(setFile(root, id), { force: true });

/** The set with one editor's proposal put in (replacing its earlier one), or why it can't be. */
export function withProposal(set: ProposalSet | null, change_id: string, hotel: string, editor: EditorName, p: Proposal): ProposalSet | { reason: string } {
  if (set && set.hotel !== hotel) return { reason: `Change ${change_id} is for ${set.hotel}, not ${hotel}: use another change id.` };
  return { change_id, hotel, proposals: { ...(set?.proposals ?? {}), [editor]: p } };
}

/** Every edit and confirm in a set, in editor order (renderHotelEdits orders the kinds itself). */
export function allEdits(set: ProposalSet): { edits: HotelEdit[]; confirm: string[] } {
  const ps = EDITOR_NAMES.map((n) => set.proposals[n]).filter((p): p is Proposal => !!p);
  return { edits: ps.flatMap((p) => p.edits), confirm: [...new Set(ps.flatMap((p) => p.confirm))] };
}

/** Edits an editor may not propose (outside its kinds). */
export const outOfScope = (editor: EditorName, edits: { kind: EditKind; target: string }[]) => edits.filter((e) => ownerOf(e) !== editor);

/** Which editor's kind of edit would fix a lint error, if it's one that another part of the change fixes. */
export function fixedBy(error: string): EditorName | undefined {
  if (/unknown value \{\{(facts|rules)\./.test(error) || /rules\.yaml doesn't set /.test(error) || /which tools\.yaml has off/.test(error)) return 'settings-editor';
  if (/no SOP topic shows it|not put into effect yet|changed since DOSS last confirmed/.test(error)) return 'sop-editor';
  return undefined;
}

/**
 * Splits a preview's new errors: the ones only another editor's part can fix, while that editor hasn't proposed
 * yet, are "waiting for <kind>" (expected mid-change); the rest are failures this editor has to fix.
 */
export function sortErrors(errors: string[], me: EditorName, proposed: EditorName[]) {
  const failures: string[] = [];
  const waiting: { editor: EditorName; kinds: readonly string[]; error: string }[] = [];
  for (const error of errors) {
    const by = fixedBy(error);
    if (by && by !== me && !proposed.includes(by)) waiting.push({ editor: by, kinds: EDITOR_KINDS[by], error });
    else failures.push(error);
  }
  return { failures, waiting };
}

/** Folders under a directory, deepest first. */
const dirsDeepestFirst = (d: string): string[] =>
  existsSync(d) ? readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).flatMap((e) => [...dirsDeepestFirst(join(d, e.name)), join(d, e.name)]) : [];

/**
 * Renders a whole proposal set (the BAML editors) and lints the result on a scratch copy of the hotel; the repo
 * isn't touched. Returns the files and diff against the hotel as it is, and the errors the change would add.
 */
export async function previewChange(root: string, set: ProposalSet) {
  const { edits, confirm } = allEdits(set);
  const rendered = await renderHotelEdits(root, set.hotel, edits, currentHotelEditor(), confirm);
  const scratch = mkdtempSync(join(tmpdir(), 'doss-preview-'));
  try {
    cpSync(join(root, 'hotels', set.hotel), join(scratch, 'hotels', set.hotel), { recursive: true });
    cpSync(join(root, 'hotels', '_base'), join(scratch, 'hotels', '_base'), { recursive: true });
    if (existsSync(join(root, 'pms'))) cpSync(join(root, 'pms'), join(scratch, 'pms'), { recursive: true });
    for (const c of rendered) {
      const abs = join(scratch, c.path);
      if (c.content === null) rmSync(abs, { force: true });
      else {
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, c.content);
      }
    }
    // A deleted topic leaves an empty folder, which would read as a topic without its sop.md.
    for (const d of dirsDeepestFirst(join(scratch, 'hotels', set.hotel))) if (!readdirSync(d).length) rmdirSync(d);
    const before = new Set(hotelReport(root, set.hotel).errors);
    return {
      files: rendered.map((c) => `${c.path}${c.content === null ? ' (deleted)' : ''}`),
      diff: rendered.map((c) => unifiedDiff(c.path, currentContent(root, c.path), c.content)).join('\n'),
      errors: hotelReport(scratch, set.hotel).errors.filter((e) => !before.has(e)),
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const MAX_DIFF = 20_000;
const edit = z.object({
  kind: z.enum(EDIT_KINDS),
  target: z.string().describe('setting key; "facts" / "tools"; SOP topic id (a new id creates the topic); prompt or KB id, a new one as <topic>/<id>; for delete prompt/<id>, kb/<id> or sop/<topic>'),
  instruction: z.string().default('').describe('What to change, in plain words, with the exact values the owner gave'),
});

/** propose_edits for one editor: limited to its kinds; previews the change's whole set; never writes hotels/. */
export function proposeEditsTool(editor: EditorName) {
  const kinds = EDITOR_KINDS[editor];
  const canConfirm = editor === 'sop-editor';
  return createTool({
    id: 'propose_edits',
    description: `Propose your edits (${kinds.join(', ')}${editor === 'settings-editor' ? '' : `, or delete ${kinds[0]}/<id>`}) for a hotel change. They replace your earlier proposal for the same change_id. Previews the change as a whole (every editor's proposals, rendered and checked on a scratch copy: nothing is written) and returns the diff and the problems your edits cause. "waiting_for" lists parts another editor hasn't proposed yet: that's expected, not your error. Fix any errors by rewriting your instructions and proposing again.`,
    inputSchema: z.object({
      change_id: z.string().regex(CHANGE_ID).describe('The change id DOSS gave you'),
      hotel: z.string().regex(/^[a-z0-9-]+$/).describe('Hotel folder name, e.g. resnexus-19175'),
      edits: z.array(edit).min(1).max(10),
      ...(canConfirm ? { confirm: z.array(z.string().regex(/^[a-z0-9-]+$/)).default([]).describe('Topics whose prompt or KB files this change edits while their text stays right') } : {}),
    }),
    execute: async (args) => {
      const { change_id, hotel, edits } = args as { change_id: string; hotel: string; edits: HotelEdit[] };
      const confirm = canConfirm ? ((args as { confirm?: string[] }).confirm ?? []) : [];
      const wrong = outOfScope(editor, edits);
      if (wrong.length) return { saved: false, change_id, reason: `You propose only ${kinds.join(', ')} edits. Leave these to the editor they belong to: ${wrong.map((e) => `${e.kind} ${e.target} (${ownerOf(e) ?? 'nobody'})`).join(', ')}.` };
      const root = repoRoot();
      const next = withProposal(readProposalSet(root, change_id), change_id, hotel, editor, { edits, confirm, at: new Date().toISOString() });
      if ('reason' in next) return { saved: false, change_id, reason: next.reason };
      const proposed = EDITOR_NAMES.filter((n) => next.proposals[n]);
      let preview: Awaited<ReturnType<typeof previewChange>>;
      try {
        preview = await previewChange(root, next);
      } catch (e) {
        const reason = (e as Error).message;
        const { failures, waiting } = sortErrors([reason], editor, proposed);
        if (failures.length) return { saved: false, change_id, status: 'failed', reason: `Not saved: ${reason}` };
        // The change can't be rendered until another editor's part is in (e.g. a prompt using a fact nobody added yet).
        writeLatest(root, change_id, editor, next);
        return { saved: true, change_id, status: 'waiting', waiting_for: waitingFor(waiting), note: 'Saved. It can be previewed once those parts are proposed.' };
      }
      const { failures, waiting } = sortErrors(preview.errors, editor, proposed);
      if (failures.length) return { saved: false, change_id, status: 'failed', errors: failures, waiting_for: waitingFor(waiting), diff: cut(preview.diff), next: 'Not saved: rewrite your instructions to fix the errors and propose again.' };
      writeLatest(root, change_id, editor, next);
      return { saved: true, change_id, status: waiting.length ? 'waiting' : 'ready', proposals: proposalCounts(next), files: preview.files, diff: cut(preview.diff), waiting_for: waitingFor(waiting) };
    },
  });
}

const cut = (diff: string) => (diff.length > MAX_DIFF ? `${diff.slice(0, MAX_DIFF)}\n…(cut)` : diff);
const proposalCounts = (s: ProposalSet) => Object.fromEntries(EDITOR_NAMES.filter((n) => s.proposals[n]).map((n) => [n, s.proposals[n]!.edits.map((e) => `${e.kind} ${e.target}`)]));
const waitingFor = (w: { editor: EditorName; kinds: readonly string[]; error: string }[]) => w.map((x) => `waiting for ${x.kinds.join('/')} (${x.editor}): ${x.error}`);

/** Saves this editor's proposal on top of the set as it is now (another editor may have proposed meanwhile). */
function writeLatest(root: string, id: string, editor: EditorName, next: ProposalSet) {
  const latest = readProposalSet(root, id);
  writeProposalSet(root, { ...next, proposals: { ...(latest?.proposals ?? {}), [editor]: next.proposals[editor] } });
}

/** DOSS's step: applies a change's whole proposal set with one update_hotel call (all or nothing). */
export const applyChangeTool = createTool({
  id: 'apply_change',
  description:
    'Apply a hotel change: every edit the hotel editors proposed for this change_id, in one update_hotel call, all or nothing, validated at the end. Call it once, after every editor the plan needs has proposed and the owner said yes in the chat. Returns the diff, validation and whether Danny needs a phone sync. If it’s refused, nothing changed and the proposals stay: send the errors to the editor they belong to, then apply again.',
  inputSchema: z.object({
    change_id: z.string().regex(CHANGE_ID),
    summary: z.string().describe('What changes for guests, in one or two plain sentences'),
  }),
  execute: async ({ change_id, summary }, ctx) => {
    const root = repoRoot();
    const set = readProposalSet(root, change_id);
    if (!set) return { applied: false, reason: `No proposals for change ${change_id}: have the hotel editors propose first.` };
    const { edits, confirm } = allEdits(set);
    if (!edits.length && !confirm.length) return { applied: false, reason: 'The proposal set is empty.' };
    if (edits.length > 15) return { applied: false, reason: `${edits.length} edits is more than one change can apply (15): split it into two changes.` };
    const result = (await hotelWriteTools.update_hotel.execute!({ hotel: set.hotel, summary, edits, confirm }, ctx)) as Record<string, unknown>;
    if (result.applied === true) removeProposalSet(root, change_id);
    return { change_id, hotel: set.hotel, edits: edits.map((e) => `${e.kind} ${e.target}`), ...result };
  },
});
