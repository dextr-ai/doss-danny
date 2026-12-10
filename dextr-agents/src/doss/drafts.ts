// Drafts: DOSS's coder subagent writes code into a throwaway copy of the repo and runs the checks there, inside an OS
// sandbox, before anything is proposed for approval. Code in a draft hasn't been approved by anyone, so the
// sandbox can't read the home folder (no .env or keys), can't reach the network, and can only write inside
// the draft and temp. Only a draft whose checks passed can be applied (apply_code_change, with approval).
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { LocalSandbox } from '@mastra/core/workspace';
import { checkPath, currentContent, deleteRepoFile, editRepoFile, unifiedDiff, writeKind, writeRepoFile } from './repo.js';

export type DraftOp = { op: 'write'; path: string; content: string } | { op: 'edit'; path: string; find: string; replace: string } | { op: 'delete'; path: string };
export type CheckResult = { name: string; ok: boolean; output: string };
export type Draft = {
  id: string;
  workspace: string;
  created_at: string;
  summary: string;
  revision: number; // bumped on every change; checks are valid for the revision they ran on
  /** Each touched file as it was in the repo when the draft first touched it (null = didn't exist). */
  base: Record<string, string | null>;
  checks?: { revision: number; passed: boolean; results: CheckResult[] };
};

const MAX_AGE_MS = 24 * 3600_000;
const draftsDir = (root: string) => join(root, '.doss', 'drafts');
const recordFile = (root: string, id: string) => join(draftsDir(root), `${id}.json`);
const profileFile = (root: string, id: string) => join(draftsDir(root), `${id}.sb`); // outside the draft, so its code can't edit it

// Not copied into a draft: secrets, data, VCS, build output, dependencies (linked separately).
const SKIP = (name: string) => /^\.env/i.test(name) || ['.git', '.doss', '.mastra', 'data', 'dist', 'node_modules', '.DS_Store'].includes(name) || /\.db(-\w+)?$/i.test(name);

export function readDraft(root: string, id: string): Draft {
  if (!/^[a-z0-9]{8,32}$/.test(id) || !existsSync(recordFile(root, id))) throw new Error(`No draft ${id}. Start one with start_draft.`);
  return JSON.parse(readFileSync(recordFile(root, id), 'utf8')) as Draft;
}
const saveDraft = (root: string, d: Draft) => writeFileSync(recordFile(root, d.id), JSON.stringify(d, null, 2));

export function discardDraft(root: string, id: string): void {
  try {
    rmSync(readDraft(root, id).workspace, { recursive: true, force: true });
  } catch {
    // already gone
  }
  rmSync(recordFile(root, id), { force: true });
  rmSync(profileFile(root, id), { force: true });
}

/** Removes drafts older than a day. */
function sweepDrafts(root: string, now = Date.now()) {
  if (!existsSync(draftsDir(root))) return;
  for (const f of readdirSync(draftsDir(root)).filter((x) => x.endsWith('.json'))) {
    const id = f.slice(0, -5);
    try {
      if (now - Date.parse(readDraft(root, id).created_at) > MAX_AGE_MS) discardDraft(root, id);
    } catch {
      rmSync(join(draftsDir(root), f), { force: true });
    }
  }
}

/** Copies the repo (no secrets or data) into a fresh temp folder, with the real dependencies linked in. */
export function createDraft(root: string, summary: string): Draft {
  sweepDrafts(root);
  const id = randomUUID().replace(/-/g, '').slice(0, 12);
  const workspace = join(realpathSync(tmpdir()), 'doss-drafts', id);
  mkdirSync(workspace, { recursive: true });
  cpSync(root, workspace, { recursive: true, filter: (src) => src === root || !SKIP(basename(src)) });
  // node_modules: a real folder of links, so tools can write their own caches (.vite-temp…) inside the draft.
  if (existsSync(join(root, 'node_modules'))) {
    mkdirSync(join(workspace, 'node_modules'));
    for (const e of readdirSync(join(root, 'node_modules'))) {
      if (/^\.(vite|cache)/.test(e)) continue;
      symlinkSync(join(root, 'node_modules', e), join(workspace, 'node_modules', e));
    }
  }
  mkdirSync(draftsDir(root), { recursive: true });
  const draft: Draft = { id, workspace, created_at: new Date().toISOString(), summary, revision: 0, base: {} };
  saveDraft(root, draft);
  return draft;
}

/**
 * Applies changes to a draft, all or nothing. Only code paths (src/, test/, pms/, doss-skills/, AGENTS.md,
 * README.md); hotel files go through update_hotel. Remembers each file's repo version the first time it's touched.
 */
export function applyToDraft(root: string, draft: Draft, ops: DraftOp[]): Draft {
  const rels = ops.map((o) => {
    const v = checkPath(o.path, 'write');
    if (!v.ok) throw new Error(v.reason);
    if (writeKind(v.path) !== 'code') throw new Error(`${o.path} is a hotel file: change it with update_hotel, not in a code draft.`);
    return v.path;
  });
  const before = new Map<string, string | null>();
  try {
    for (const [i, o] of ops.entries()) {
      const rel = rels[i];
      if (!before.has(rel)) before.set(rel, currentContent(draft.workspace, rel));
      if (o.op === 'write') writeRepoFile(draft.workspace, rel, o.content);
      else if (o.op === 'edit') editRepoFile(draft.workspace, rel, o.find, o.replace);
      else deleteRepoFile(draft.workspace, rel);
    }
  } catch (e) {
    for (const [rel, content] of before) {
      const abs = join(draft.workspace, rel);
      if (content === null) rmSync(abs, { force: true });
      else writeFileSync(abs, content);
    }
    throw e;
  }
  const base = { ...draft.base };
  for (const rel of before.keys()) if (!(rel in base)) base[rel] = currentContent(root, rel);
  const next: Draft = { ...draft, base, revision: draft.revision + 1, checks: undefined };
  saveDraft(root, next);
  return next;
}

/** The draft's changes against the repo as it is now: diff and the write/delete ops to apply. */
export function draftChanges(root: string, draft: Draft) {
  const ops: ({ op: 'write'; path: string; content: string } | { op: 'delete'; path: string })[] = [];
  const diffs: string[] = [];
  for (const rel of Object.keys(draft.base).sort()) {
    const now = currentContent(root, rel);
    const drafted = currentContent(draft.workspace, rel);
    if (now === drafted) continue;
    ops.push(drafted === null ? { op: 'delete', path: rel } : { op: 'write', path: rel, content: drafted });
    diffs.push(unifiedDiff(rel, now, drafted));
  }
  return { ops, diff: diffs.join('\n'), files: ops.map((o) => o.path) };
}

/** Files the repo changed in since the draft first touched them (the draft would overwrite those changes). */
export function staleFiles(root: string, draft: Draft): string[] {
  return Object.entries(draft.base).filter(([rel, base]) => currentContent(root, rel) !== base).map(([rel]) => rel);
}

// ---- the sandbox ----

/** The checks, run with node directly (pnpm wants the network). */
export const DRAFT_CHECKS: [string, string][] = [
  ['typecheck', 'node node_modules/typescript/bin/tsc --noEmit'],
  ['test', 'node node_modules/vitest/vitest.mjs run'],
  ['lint_hotels', 'node --import tsx src/scripts/check.ts'],
];

const q = (p: string) => JSON.stringify(p); // SBPL string literal

/**
 * The seatbelt profile for a draft: Mastra's generated LocalSandbox profile (deny by default, no network,
 * writes only in the draft and temp), plus no reading file contents anywhere in the home folder except the
 * draft and the real node_modules. File metadata stays readable so module resolution works.
 */
export function seatbeltProfile(workspace: string, nodeModules: string, home = homedir()): string {
  return `(version 1)
; dextr draft sandbox (based on Mastra's LocalSandbox profile)
(deny default (with message "dextr-draft-sandbox"))
(allow process-exec)
(allow process-fork)
(allow process-info* (target same-sandbox))
(allow signal (target same-sandbox))
(allow mach-lookup
  (global-name "com.apple.distributed_notifications@Uv3")
  (global-name "com.apple.logd")
  (global-name "com.apple.system.logger")
  (global-name "com.apple.system.notification_center")
  (global-name "com.apple.system.opendirectoryd.libinfo")
  (global-name "com.apple.system.opendirectoryd.membership")
  (global-name "com.apple.bsd.dirhelper")
  (global-name "com.apple.securityd.xpc")
  (global-name "com.apple.SecurityServer")
  (global-name "com.apple.trustd.agent"))
(allow ipc-posix-shm)
(allow ipc-posix-sem)
(allow user-preference-read)
(allow sysctl-read)
(allow file-ioctl (literal "/dev/null") (literal "/dev/zero") (literal "/dev/random") (literal "/dev/urandom") (literal "/dev/tty"))
(allow file-write-data (literal "/dev/null") (literal "/dev/zero") (literal "/dev/random") (literal "/dev/urandom") (literal "/dev/tty"))
(allow file-read*)
(deny file-read-data (subpath ${q(home)}))
(allow file-read-data (subpath ${q(nodeModules)}))
(allow file-read-data (subpath ${q(workspace)}))
(allow file-write* (subpath ${q(workspace)}))
(allow file-write* (subpath "/private/tmp"))
(allow file-write* (subpath "/var/folders"))
(allow file-write* (subpath "/private/var/folders"))
(deny network* (with message "dextr-draft-sandbox-network"))
`;
}

const trim = (s: string) => (s.length > 4000 ? `…${s.slice(-4000)}` : s);

/** Runs the checks in the draft, sandboxed. Refuses to run them unsandboxed. */
export async function checkDraft(root: string, draft: Draft): Promise<Draft> {
  if (LocalSandbox.detectIsolation().backend !== 'seatbelt') {
    throw new Error('Draft checks need the macOS sandbox (seatbelt), which isn’t available here, so they were not run. Ask the Dextr team.');
  }
  const nodeModules = realpathSync(join(root, 'node_modules'));
  writeFileSync(profileFile(root, draft.id), seatbeltProfile(realpathSync(draft.workspace), nodeModules));
  const sandbox = new LocalSandbox({
    workingDirectory: draft.workspace,
    isolation: 'seatbelt',
    timeout: 300_000,
    // DEXTR_DRAFT tells tests they run inside a draft sandbox (which can't start another one).
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: draft.workspace, CI: '1', NO_COLOR: '1', DEXTR_DRAFT: '1' },
    nativeSandbox: { allowNetwork: false, seatbeltProfilePath: profileFile(root, draft.id) },
  });
  const results: CheckResult[] = [];
  try {
    await sandbox.start();
    for (const [name, cmd] of DRAFT_CHECKS) {
      const r = await sandbox.executeCommand!(cmd, [], { timeout: 300_000 } as never).catch((e: Error) => ({ exitCode: -1, stdout: '', stderr: e.message }));
      // stderr first: the trimmed tail should end with the tool's own summary (stdout).
      const out = `${r.stderr ? `${r.stderr}\n` : ''}${r.stdout ?? ''}`.replace(/\x1b\[[0-9;]*m/g, '');
      results.push({ name, ok: r.exitCode === 0, output: trim(out.trim()) });
    }
  } finally {
    await sandbox.stop?.().catch(() => undefined);
  }
  const next: Draft = { ...draft, checks: { revision: draft.revision, passed: results.every((r) => r.ok), results } };
  saveDraft(root, next);
  return next;
}

/** Whether the draft's latest revision passed its checks. */
export const draftPassed = (d: Draft) => !!d.checks && d.checks.revision === d.revision && d.checks.passed;
