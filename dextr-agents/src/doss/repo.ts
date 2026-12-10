// DOSS's hands on the codebase: file access in the local repo under one path policy, backups so every
// change can be undone, and the fixed set of checks it may run. No free-form shell, no git.
import { execFile, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, normalize, relative } from 'node:path';
import { promisify } from 'node:util';
import { splitFrontmatter } from '../hotelkit/load.js';

const run = promisify(execFile);

// ---- path policy (pure) ----

export type Verdict = { ok: true; path: string } | { ok: false; reason: string };

// Never readable or writable: secrets, data, VCS internals, dependencies, build output.
// Matched case-insensitively: macOS filesystems treat ".ENV" and ".env" as the same file.
const DENY = [/^\.env/i, /(^|\/)\.env[^/]*$/i, /^data(\/|$)/i, /^\.git(\/|$)/i, /(^|\/)node_modules(\/|$)/i, /^\.doss(\/|$)/i, /(^|\/)\.mastra(\/|$)/i, /\.db(-\w+)?$/i, /(^|\/)\.ssh(\/|$)/i];
// Hotel config, and each SOP topic's folder (its sop.md, prompt sections and KB topics): applied directly, validated.
// Only these file names: anything else in a hotel folder (scripts, tests, the old flat prompt/ kb/ sop/ files…)
// would be code that skipped approval.
const CONFIG = [
  /^hotels\/(?!_base\/)[a-z0-9-]+\/(hotel|facts|rules|tools)\.yaml$/,
  /^hotels\/(?!_base\/)[a-z0-9-]+\/topics\/\d+-[a-z0-9-]+\/(sop|prompt|prompt-[a-z0-9-]+|kb|kb-[a-z0-9-]+)\.md$/,
];
// Code and anything that changes how the system runs: one human approval per change (apply_code_change).
// Shared base sections (hotels/_base/) affect every hotel, so they change like code: drafted, checked, approved.
const CODE = [/^src\//, /^test\//, /^pms\//, /^doss-skills\/(builtin|learned)\//, /^AGENTS\.md$/, /^README\.md$/, /^hotels\/_base\/(prompt|kb)\/[a-z0-9-]+\.md$/];
const WRITE = [...CONFIG, ...CODE];
const WRITE_HELP =
  'DOSS can write hotel files (hotels/<slug>/{hotel,facts,rules,tools}.yaml and topics/NN-<topic>/{sop,prompt,prompt-<id>,kb,kb-<id>}.md), backend code (src/, test/), PMS capabilities (pms/) and skills (doss-skills/). ' +
  'Shared base sections (hotels/_base/prompt and kb) change only as code (a draft from the coder subagent, then approval). Dependencies (package.json, lockfile), secrets and data need the Dextr team.';

export type WriteKind = 'config' | 'code';
/** Which kind of change a writable path is: config (validated, applied directly) or code (needs approval). */
export const writeKind = (path: string): WriteKind => (CONFIG.some((r) => r.test(path)) ? 'config' : 'code');

/** Normalises a repo-relative path and checks it against the policy. */
export function checkPath(raw: string, mode: 'read' | 'write'): Verdict {
  if (!raw || raw.includes('\\') || raw.includes('\0') || raw.startsWith('/') || /^[a-zA-Z]:/.test(raw)) return { ok: false, reason: 'use a path relative to the repo root, like src/danny/tools.ts' };
  const path = normalize(raw).replace(/\/+$/, '');
  if (path === '.' || path.startsWith('..')) return { ok: false, reason: 'path is outside the repo' };
  if (DENY.some((r) => r.test(path))) return { ok: false, reason: `${path} is off limits (secrets, data, git internals, dependencies or build output)` };
  // Writable areas are matched case-sensitively on purpose: "SRC/x" isn't a path DOSS should create.
  if (mode === 'write' && !WRITE.some((r) => r.test(path))) return { ok: false, reason: `${path} isn't writable by DOSS. ${WRITE_HELP}` };
  return { ok: true, path };
}

/** A hotel prompt section or KB topic marked `editable: false` can't be changed by DOSS. */
export function lockedByFrontmatter(path: string, existing: string | null): boolean {
  // A hotel's own locked sections. Shared base sections are always marked locked; they change only through approved code.
  if (!existing || !/^hotels\/(?!_base\/)[^/]+\/topics\/[^/]+\/(prompt|kb)(-[^/]+)?\.md$/.test(path)) return false;
  try {
    return (splitFrontmatter(existing).meta as { editable?: unknown })?.editable === false;
  } catch {
    return false;
  }
}

// ---- file operations ----

/**
 * Resolves a policy-checked path to an absolute one. Refuses symlinks anywhere along the path and
 * re-checks the real location, so case tricks and links can't reach denied files.
 */
const resolveIn = (root: string, raw: string, mode: 'read' | 'write') => {
  const v = checkPath(raw, mode);
  if (!v.ok) throw new Error(v.reason);
  const realRoot = realpathSync(root);
  const abs = join(realRoot, v.path);
  let cur = realRoot;
  for (const part of v.path.split('/')) {
    cur = join(cur, part);
    if (!existsSync(cur)) break;
    if (lstatSync(cur).isSymbolicLink()) throw new Error(`${v.path} goes through a link, which DOSS doesn't follow`);
  }
  if (existsSync(abs)) {
    const real = relative(realRoot, realpathSync(abs));
    if (real.startsWith('..') || !checkPath(real, mode).ok || DENY.some((r) => r.test(real))) throw new Error(`${v.path} is off limits`);
  }
  if (relative(realRoot, abs).startsWith('..')) throw new Error('path is outside the repo');
  return { rel: v.path, abs };
};

export function readRepoFile(root: string, path: string, maxBytes = 120_000): string {
  const { abs, rel } = resolveIn(root, path, 'read');
  if (!existsSync(abs)) throw new Error(`${rel} doesn't exist`);
  const text = readFileSync(abs, 'utf8');
  return text.length > maxBytes ? `${text.slice(0, maxBytes)}\n…(truncated at ${maxBytes} bytes)` : text;
}

export function writeRepoFile(root: string, path: string, content: string): { rel: string; created: boolean } {
  const { abs, rel } = resolveIn(root, path, 'write');
  const existing = existsSync(abs) ? readFileSync(abs, 'utf8') : null;
  if (lockedByFrontmatter(rel, existing)) throw new Error(`${rel} is marked editable: false. Ask the Dextr team to change it.`);
  if (lockedByFrontmatter(rel, content) && existing === null) throw new Error(`New files can't start as editable: false; only the Dextr team locks sections.`);
  if (/^hotels\/[^/]+\/topics\/[^/]+\/sop\.md$/.test(rel) && !/^---\r?\n/.test(content)) throw new Error(`${rel}: an SOP topic starts with its frontmatter (---, title: ..., ---)`);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content.endsWith('\n') ? content : `${content}\n`);
  return { rel, created: existing === null };
}

/** Replaces exactly one occurrence of `find` (so edits are unambiguous). */
export function editRepoFile(root: string, path: string, find: string, replace: string): { rel: string } {
  const current = readRepoFile(root, path, Number.MAX_SAFE_INTEGER);
  const count = find ? current.split(find).length - 1 : 0;
  if (count !== 1) throw new Error(count ? `the text to replace appears ${count} times; include more context so it's unique` : `the text to replace wasn't found in ${path}`);
  return writeRepoFile(root, path, current.replace(find, () => replace));
}

export function deleteRepoFile(root: string, path: string): { rel: string } {
  const { abs, rel } = resolveIn(root, path, 'write');
  if (!existsSync(abs)) throw new Error(`${rel} doesn't exist`);
  if (lockedByFrontmatter(rel, readFileSync(abs, 'utf8'))) throw new Error(`${rel} is marked editable: false.`);
  if (statSync(abs).isDirectory()) throw new Error('delete files one at a time');
  rmSync(abs);
  return { rel };
}

export function listRepoFiles(root: string, dir = '.', limit = 400): string[] {
  const start = dir === '.' || dir === '' ? root : resolveIn(root, dir, 'read').abs;
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (out.length >= limit) return;
      const rel = relative(root, join(d, e.name));
      if (!checkPath(rel, 'read').ok) continue;
      if (e.isDirectory()) walk(join(d, e.name));
      else out.push(rel);
    }
  };
  if (existsSync(start)) walk(start);
  return out.sort();
}

export async function searchRepo(root: string, pattern: string, dir = '.'): Promise<string[]> {
  const where = dir === '.' || dir === '' ? '.' : resolveIn(root, dir, 'read').rel;
  try {
    const { stdout } = await run(
      'grep',
      ['-rnIE', '--exclude-dir=node_modules', '--exclude-dir=.git', '--exclude-dir=data', '--exclude-dir=.mastra', '--exclude-dir=.doss', '--exclude=.env*', '--exclude=*.db*', '-e', pattern, where],
      { cwd: root, maxBuffer: 4_000_000, timeout: 20_000 },
    );
    return stdout.split('\n').filter(Boolean).slice(0, 200);
  } catch (e) {
    if ((e as { code?: number }).code === 1) return []; // grep: no matches
    throw e;
  }
}

// ---- backups and undo ----

// backup null = the file didn't exist; batch groups the files of one change (undone together).
type BackupEntry = { at: string; path: string; backup: string | null; batch?: string };
const backupsDir = (root: string) => join(root, '.doss', 'backups');
const logFile = (root: string) => join(backupsDir(root), 'log.jsonl');

/** Saves the previous content of a file before DOSS changes it. */
export function backupFile(root: string, rel: string, before: string | null, batch?: string): void {
  const at = new Date().toISOString();
  let backup: string | null = null;
  if (before !== null) {
    // Unique per backup: two changes to one file can land in the same millisecond (e.g. one code batch).
    backup = join(`${at.replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`, rel);
    mkdirSync(dirname(join(backupsDir(root), backup)), { recursive: true });
    writeFileSync(join(backupsDir(root), backup), before);
  }
  mkdirSync(backupsDir(root), { recursive: true });
  appendFileSync(logFile(root), JSON.stringify({ at, path: rel, backup, ...(batch ? { batch } : {}) } satisfies BackupEntry) + '\n');
}

const readLog = (root: string): BackupEntry[] =>
  existsSync(logFile(root)) ? readFileSync(logFile(root), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as BackupEntry) : [];

/** Restores a file to how it was before DOSS's most recent change to it (deleting it if DOSS created it). */
export type UndoStep = { rel: string; content: string | null; index: number };

/**
 * What undoing the latest change to a file would restore: that file, or every file of the change it was
 * part of (one update_hotel call). Nothing is changed and the log is untouched until commitUndo.
 */
export function undoPlan(root: string, path: string): UndoStep[] {
  const { rel } = resolveIn(root, path, 'write');
  const log = readLog(root);
  const last = log.map((e) => e.path).lastIndexOf(rel);
  if (last < 0) throw new Error(`No DOSS change to ${rel} to undo.`);
  const batch = log[last].batch;
  const indices = batch ? log.flatMap((e, i) => (e.batch === batch ? [i] : [])) : [last];
  // Restoring a file that a later change touched would silently wipe that change: undo the later one first.
  for (const i of indices) {
    const later = log.findIndex((e, j) => j > i && e.path === log[i].path && !indices.includes(j));
    if (later >= 0) throw new Error(`${log[i].path} was changed again later (${log[later].at}), so this change can't be undone on its own. Undo that later change first.`);
  }
  return indices.map((i) => ({ rel: log[i].path, index: i, content: log[i].backup === null ? null : readFileSync(join(backupsDir(root), log[i].backup!), 'utf8') }));
}

/** Removes undone changes from the log (after the files were restored). */
export function commitUndo(root: string, steps: UndoStep[]): void {
  const drop = new Set(steps.map((s) => s.index));
  writeFileSync(logFile(root), readLog(root).filter((_, i) => !drop.has(i)).map((e) => JSON.stringify(e) + '\n').join(''));
}

/** Undoes the latest change to one file right away (code files: approved by a person first). */
export function undoLast(root: string, path: string): { rel: string; restored: 'previous version' | 'removed (DOSS created it)' } {
  const { rel, abs } = resolveIn(root, path, 'write');
  const log = readLog(root);
  const i = log.map((e) => e.path).lastIndexOf(rel);
  if (i < 0) throw new Error(`No DOSS change to ${rel} to undo.`);
  const entry = log[i];
  if (entry.backup === null) rmSync(abs, { force: true });
  else {
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, readFileSync(join(backupsDir(root), entry.backup), 'utf8'));
  }
  writeFileSync(logFile(root), log.filter((_, j) => j !== i).map((e) => JSON.stringify(e) + '\n').join(''));
  return { rel, restored: entry.backup === null ? 'removed (DOSS created it)' : 'previous version' };
}

/** DOSS's recent changes, newest first. */
export const recentChanges = (root: string, limit = 30) => readLog(root).reverse().slice(0, limit).map(({ at, path, backup }) => ({ at, path, created: backup === null }));

/** Unified diff between two versions of a file (empty string if identical). */
export function unifiedDiff(rel: string, before: string | null, after: string | null): string {
  const dir = mkdtempSync(join(tmpdir(), 'doss-diff-'));
  try {
    writeFileSync(join(dir, 'a'), before ?? '');
    writeFileSync(join(dir, 'b'), after ?? '');
    const out = spawnSync('diff', ['-u', '--label', before === null ? '/dev/null' : `a/${rel}`, '--label', after === null ? '/dev/null' : `b/${rel}`, join(dir, 'a'), join(dir, 'b')], { encoding: 'utf8' }).stdout;
    return out.length > 12_000 ? `${out.slice(0, 12_000)}\n…(truncated)` : out;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Current content of a repo file, or null if it doesn't exist. */
export function currentContent(root: string, path: string): string | null {
  const { abs } = resolveIn(root, path, 'write');
  return existsSync(abs) ? readFileSync(abs, 'utf8') : null;
}

/** Puts a file back to given content (null = remove it). Used to revert an edit that broke validation. */
export function restoreContent(root: string, path: string, content: string | null): { rel: string } {
  const { abs, rel } = resolveIn(root, path, 'write');
  if (content === null) rmSync(abs, { force: true });
  else {
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  return { rel };
}

// ---- the checks DOSS may run ----

export const CHECKS = {
  typecheck: ['pnpm', ['-s', 'typecheck']],
  test: ['pnpm', ['-s', 'test']],
  // Not `pnpm check`: that loads .env, and checks must run without secrets.
  lint_hotels: ['node', ['--import', 'tsx', 'src/scripts/check.ts']],
} as const satisfies Record<string, readonly [string, readonly string[]]>;
export type CheckName = keyof typeof CHECKS;

/**
 * Checks run code DOSS may have written (tests), so they get a minimal environment: no API keys,
 * tokens or secrets from the server's env. Anything a check needs must be listed here.
 */
export function checkEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const keep = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'SHELL', 'USER'];
  return { ...Object.fromEntries(keep.filter((k) => env[k] !== undefined).map((k) => [k, env[k]])), CI: '1', FORCE_COLOR: '0', NO_COLOR: '1' };
}

export async function runCheck(root: string, name: CheckName): Promise<{ name: CheckName; ok: boolean; output: string }> {
  const [cmd, args] = CHECKS[name];
  try {
    const { stdout, stderr } = await run(cmd, [...args], { cwd: root, timeout: 240_000, maxBuffer: 8_000_000, env: checkEnv() });
    return { name, ok: true, output: tail(`${stdout}${stderr}`) };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message: string };
    return { name, ok: false, output: tail(`${err.stdout ?? ''}${err.stderr ?? ''}` || err.message) };
  }
}

const tail = (s: string, n = 4000) => (s.length > n ? `…${s.slice(-n)}` : s).trim();
