import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { repoRoot } from '../paths.js';
import { applyToDraft, checkDraft, createDraft, draftChanges, draftPassed, readDraft, staleFiles, type DraftOp } from './drafts.js';
import { currentContent, listRepoFiles, readRepoFile, searchRepo } from './repo.js';

// Tools that work inside a draft (a throwaway copy of the repo, see drafts.ts). The coder gets all of them;
// the reviewer and DOSS only the read ones. Every write goes through applyToDraft, so the path policy holds
// (code paths only, never hotel files, secrets or anything outside the draft) and any change invalidates
// the last checks. Nothing here applies a draft to the repo: that's apply_code_change, with approval.

const root = () => repoRoot();

/** The most text one write or edit may carry: big tool-call arguments break the model's JSON. */
export const MAX_CHUNK = 6000;

const draftId = z.string().describe('The draft id start_draft returned');
const draftPath = z.string().describe('Path relative to the repo root, e.g. src/hotelkit/configs/pets.ts');
const chunk = z.string().max(MAX_CHUNK, `At most ${MAX_CHUNK} characters per call: write a long file in parts (mode append) or change it with several edits`);

/** Runs a draft change and reports a refusal as data, so the model can fix it and try again. */
function change(draft_id: string, ops: DraftOp[]) {
  try {
    const d = applyToDraft(root(), readDraft(root(), draft_id), ops);
    return { ok: true as const, draft_id, revision: d.revision, files: ops.map((o) => o.path) };
  } catch (e) {
    return { ok: false as const, draft_id, reason: (e as Error).message };
  }
}

/** Lines from..to (1-based, inclusive) of a text, with the total line count. */
export function lineRange(text: string, from?: number, to?: number) {
  const lines = text.split('\n');
  if (text.endsWith('\n')) lines.pop();
  const start = Math.max(1, from ?? 1);
  const end = Math.min(lines.length, to ?? lines.length);
  return { total_lines: lines.length, from_line: start, to_line: end, content: lines.slice(start - 1, end).join('\n') };
}

/** The new content of a file for a write mode, or a reason it can't be written that way. */
export function writeContent(mode: 'create' | 'append' | 'replace', current: string | null, content: string): { content: string } | { reason: string } {
  if (mode === 'create' && current !== null) return { reason: 'The file exists: change it with edit_draft_file, or use mode replace for a small file.' };
  if (mode === 'append' && current === null) return { reason: 'The file doesn’t exist yet: write its first part with mode create.' };
  if (mode === 'append') return { content: current + content };
  return { content };
}

export const draftReadTools = {
  list_draft_files: createTool({
    id: 'list_draft_files',
    description: 'List files in a draft under a folder (e.g. "src/hotelkit/configs"). Secrets, data and dependencies are never listed.',
    inputSchema: z.object({ draft_id: draftId, dir: z.string().default('.') }),
    execute: async ({ draft_id, dir }) => ({ files: listRepoFiles(readDraft(root(), draft_id).workspace, dir) }),
  }),

  read_draft_file: createTool({
    id: 'read_draft_file',
    description: 'Read a file as it is in a draft (the repo copy with the draft’s changes). Optionally only lines from_line..to_line of a long file.',
    inputSchema: z.object({ draft_id: draftId, path: draftPath, from_line: z.number().int().positive().optional(), to_line: z.number().int().positive().optional() }),
    execute: async ({ draft_id, path, from_line, to_line }) => {
      const text = readRepoFile(readDraft(root(), draft_id).workspace, path, Number.MAX_SAFE_INTEGER);
      const r = lineRange(text, from_line, to_line);
      const slice = r.content.length > 60_000 ? `${r.content.slice(0, 60_000)}\n…(cut: read a smaller line range)` : r.content;
      return { path, ...r, content: slice };
    },
  }),

  search_draft: createTool({
    id: 'search_draft',
    description: 'Search file contents in a draft with a regular expression (grep -E). Returns path:line:text matches.',
    inputSchema: z.object({ draft_id: draftId, pattern: z.string(), dir: z.string().default('.') }),
    execute: async ({ draft_id, pattern, dir }) => ({ matches: await searchRepo(readDraft(root(), draft_id).workspace, pattern, dir) }),
  }),

  draft_diff: createTool({
    id: 'draft_diff',
    description: 'What a draft changes against the repo as it is now: the files, a unified diff, the latest check results (and whether they are for the current version), and files the repo changed in since the draft started.',
    inputSchema: z.object({ draft_id: draftId }),
    execute: async ({ draft_id }) => {
      const d = readDraft(root(), draft_id);
      const { files, diff } = draftChanges(root(), d);
      return {
        draft_id,
        summary: d.summary,
        files,
        diff,
        checks_current: !!d.checks && d.checks.revision === d.revision,
        checks_passed: draftPassed(d),
        checks: d.checks?.results.map((r) => ({ check: r.name, ok: r.ok, output: r.ok ? r.output.slice(-400) : r.output })) ?? [],
        changed_in_repo_since: staleFiles(root(), d),
      };
    },
  }),
};

export const draftWriteTools = {
  start_draft: createTool({
    id: 'start_draft',
    description: 'Start a draft: a private copy of the repo (no secrets or data) where nothing is live. Returns its draft_id for every other draft tool.',
    inputSchema: z.object({ summary: z.string().describe('What the change is for, in a sentence (kept with the draft)') }),
    execute: async ({ summary }) => ({ draft_id: createDraft(root(), summary).id }),
  }),

  write_draft_file: createTool({
    id: 'write_draft_file',
    description: `Write a file in a draft. mode create: a new file (its first part); append: add the next part to the end of a file; replace: overwrite a small file whole. At most ${MAX_CHUNK} characters per call, so write a long new file in several parts, each ending at a line break, and change existing files with edit_draft_file. Code paths only (src/, test/, pms/, doss-skills/, hotels/_base/, AGENTS.md, README.md); hotel files are changed by DOSS with update_hotel, never in a draft.`,
    inputSchema: z.object({ draft_id: draftId, path: draftPath, mode: z.enum(['create', 'append', 'replace']), content: chunk }),
    execute: async ({ draft_id, path, mode, content }) => {
      let current: string | null;
      try {
        current = currentContent(readDraft(root(), draft_id).workspace, path);
      } catch (e) {
        return { ok: false as const, draft_id, reason: (e as Error).message };
      }
      const next = writeContent(mode, current, content);
      return 'reason' in next ? { ok: false as const, draft_id, reason: next.reason } : change(draft_id, [{ op: 'write', path, content: next.content }]);
    },
  }),

  edit_draft_file: createTool({
    id: 'edit_draft_file',
    description: 'Change a file in a draft by replacing exact text: each `find` must appear exactly once in the file (include enough context). Several edits to one file apply in order, all or nothing. Read the file first (read_draft_file).',
    inputSchema: z.object({ draft_id: draftId, path: draftPath, edits: z.array(z.object({ find: chunk, replace: chunk })).min(1).max(20) }),
    execute: async ({ draft_id, path, edits }) => change(draft_id, edits.map((e) => ({ op: 'edit' as const, path, find: e.find, replace: e.replace }))),
  }),

  delete_draft_file: createTool({
    id: 'delete_draft_file',
    description: 'Delete a file in a draft.',
    inputSchema: z.object({ draft_id: draftId, path: draftPath }),
    execute: async ({ draft_id, path }) => change(draft_id, [{ op: 'delete', path }]),
  }),

  run_draft_checks: createTool({
    id: 'run_draft_checks',
    description: 'Run typecheck, tests and the hotel linter in the draft, inside a locked-down sandbox (no network, no home folder). Returns each check’s result and output. Results count only for the draft as it is now: any later change needs another run.',
    inputSchema: z.object({ draft_id: draftId }),
    execute: async ({ draft_id }) => {
      let d;
      try {
        d = await checkDraft(root(), readDraft(root(), draft_id));
      } catch (e) {
        return { draft_id, checks_ran: false, reason: (e as Error).message };
      }
      return {
        draft_id,
        checks_passed: d.checks!.passed,
        checks: d.checks!.results.map((r) => ({ check: r.name, ok: r.ok, output: r.ok ? r.output.slice(-600) : r.output })),
        files: draftChanges(root(), d).files,
      };
    },
  }),
};
