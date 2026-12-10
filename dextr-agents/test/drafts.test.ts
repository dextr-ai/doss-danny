import { describe, expect, it } from 'vitest';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { LocalSandbox } from '@mastra/core/workspace';
import { applyToDraft, checkDraft, createDraft, discardDraft, draftChanges, draftPassed, readDraft, staleFiles } from '../src/doss/drafts.js';

const REPO = join(import.meta.dirname, '..');
// Sandboxed checks need macOS seatbelt, and can't run inside a draft's own sandbox (no nesting).
const sandboxed = LocalSandbox.detectIsolation().backend === 'seatbelt' && !process.env.DEXTR_DRAFT;

/** A throwaway "repo" to draft from: a copy of this one (no secrets), with the real node_modules linked. */
function fakeRepo() {
  const root = mkdtempSync(join(tmpdir(), 'drafts-root-'));
  cpSync(REPO, root, { recursive: true, filter: (src) => src === REPO || !['node_modules', '.git', '.doss', '.mastra', 'data', 'dist'].includes(basename(src)) && !/^\.env/.test(basename(src)) });
  symlinkSync(join(REPO, 'node_modules'), join(root, 'node_modules'));
  writeFileSync(join(root, '.env'), 'SECRET=should-never-be-copied\n');
  mkdirSync(join(root, 'data'));
  writeFileSync(join(root, 'data', 'danny.db'), 'x');
  return { root, done: () => rmSync(root, { recursive: true, force: true }) };
}

describe('drafts', () => {
  it('copy the repo without secrets or data, with dependencies linked and caches local', () => {
    const { root, done } = fakeRepo();
    try {
      const d = createDraft(root, 't');
      expect(existsSync(join(d.workspace, 'src/doss/tools.ts'))).toBe(true);
      expect(existsSync(join(d.workspace, '.env'))).toBe(false);
      expect(existsSync(join(d.workspace, 'data'))).toBe(false);
      expect(lstatSync(join(d.workspace, 'node_modules')).isSymbolicLink()).toBe(false);
      expect(lstatSync(join(d.workspace, 'node_modules', 'zod')).isSymbolicLink()).toBe(true);
      expect(readdirSync(join(d.workspace, 'node_modules')).some((e) => e.startsWith('.vite'))).toBe(false);
      discardDraft(root, d.id);
      expect(existsSync(d.workspace)).toBe(false);
    } finally {
      done();
    }
  });

  it('take code changes only, all or nothing, and remember the repo version of each file', () => {
    const { root, done } = fakeRepo();
    try {
      let d = createDraft(root, 't');
      expect(() => applyToDraft(root, d, [{ op: 'write', path: 'hotels/resnexus-19175/rules.yaml', content: 'x' }])).toThrow(/update_hotel/);
      expect(() => applyToDraft(root, d, [{ op: 'write', path: '.env', content: 'x' }])).toThrow();
      expect(() => applyToDraft(root, d, [{ op: 'write', path: 'src/new.ts', content: 'export const a = 1;\n' }, { op: 'edit', path: 'src/paths.ts', find: 'NOT THERE', replace: 'x' }])).toThrow();
      expect(existsSync(join(d.workspace, 'src/new.ts'))).toBe(false); // rolled back
      d = applyToDraft(root, d, [{ op: 'write', path: 'src/new.ts', content: 'export const a = 1;\n' }]);
      d = applyToDraft(root, readDraft(root, d.id), [{ op: 'edit', path: 'src/new.ts', find: '= 1', replace: '= 2' }]);
      expect(d.revision).toBe(2);
      expect(d.base).toEqual({ 'src/new.ts': null });
      const c = draftChanges(root, d);
      expect(c.ops).toEqual([{ op: 'write', path: 'src/new.ts', content: 'export const a = 2;\n' }]);
      expect(c.diff).toContain('+export const a = 2;');
      expect(staleFiles(root, d)).toEqual([]);
      writeFileSync(join(root, 'src/new.ts'), 'someone else\n');
      expect(staleFiles(root, d)).toEqual(['src/new.ts']);
      discardDraft(root, d.id);
    } finally {
      done();
    }
  });

  it.runIf(sandboxed)(
    'run the checks sandboxed: failures come back, and draft code can’t read the home folder or reach the network',
    async () => {
      const { root, done } = fakeRepo();
      const secretDir = mkdtempSync(join(homedir(), '.dextr-draft-test-'));
      writeFileSync(join(secretDir, 'secret.txt'), 'TOP-SECRET');
      try {
        let d = createDraft(root, 't');
        d = applyToDraft(root, d, [
          {
            op: 'write',
            path: 'test/zz-sandbox.test.ts',
            content: `import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
it('cannot read the home folder', () => { expect(() => readFileSync(${JSON.stringify(join(secretDir, 'secret.txt'))}, 'utf8')).toThrow(); });
it('cannot reach the network', async () => { await expect(fetch('https://example.com')).rejects.toThrow(); });
it('fails on purpose', () => { expect(1).toBe(2); });
`,
          },
        ]);
        d = await checkDraft(root, d);
        expect(draftPassed(d)).toBe(false);
        const test = d.checks!.results.find((r) => r.name === 'test')!;
        expect(test.output).toMatch(/1 failed/);
        expect(test.output).toMatch(/fails on purpose/);
        expect(d.checks!.results.find((r) => r.name === 'typecheck')!.ok).toBe(true);

        d = applyToDraft(root, d, [{ op: 'edit', path: 'test/zz-sandbox.test.ts', find: 'expect(1).toBe(2)', replace: 'expect(1).toBe(1)' }]);
        expect(draftPassed(d)).toBe(false); // changed since the last check
        d = await checkDraft(root, d);
        expect(d.checks!.results.map((r) => `${r.name}:${r.ok}`)).toEqual(['typecheck:true', 'test:true', 'lint_hotels:true']);
        expect(draftPassed(d)).toBe(true);
        discardDraft(root, d.id);
      } finally {
        rmSync(secretDir, { recursive: true, force: true });
        done();
      }
    },
    300_000,
  );

  it.runIf(sandboxed)(
    'apply_code_change takes a passing draft exactly, and refuses failing, stale or undrafted code',
    async () => {
      const { root, done } = fakeRepo();
      process.env.DEXTR_ROOT = root;
      try {
        const { dossTools } = await import('../src/doss/tools.js');
        const { draftWriteTools } = await import('../src/doss/draft-tools.js');
        const tools = { ...dossTools, ...draftWriteTools };
        const run = (t: keyof typeof tools, a: object) => (tools[t].execute as (a: object, c: never) => Promise<Record<string, unknown>>)(a, {} as never);
        const content = 'export const hello = (n: string) => `hi ${n}`;\n';

        expect(await run('apply_code_change', { summary: 't', changes: [{ op: 'write', path: 'src/hello.ts', content }] })).toMatchObject({ applied: false });

        // The coder's flow: start a draft, write, check, fix, check again.
        const { draft_id } = await run('start_draft', { summary: 't' });
        expect(await run('write_draft_file', { draft_id, path: 'src/hello.ts', mode: 'create', content: 'export const hello: number = "x";\n' })).toMatchObject({ ok: true });
        expect(await run('run_draft_checks', { draft_id })).toMatchObject({ checks_passed: false });
        expect(await run('apply_code_change', { summary: 't', draft_id })).toMatchObject({ applied: false });

        expect(await run('write_draft_file', { draft_id, path: 'src/hello.ts', mode: 'replace', content })).toMatchObject({ ok: true });
        expect(await run('run_draft_checks', { draft_id })).toMatchObject({ checks_passed: true, files: ['src/hello.ts'] });
        expect(await run('read_draft_file', { draft_id, path: 'src/hello.ts' })).toMatchObject({ content: content.trimEnd() });

        const applied = await run('apply_code_change', { summary: 't', draft_id });
        expect(applied).toMatchObject({ applied: true, files: ['src/hello.ts'] });
        expect(readFileSync(join(root, 'src/hello.ts'), 'utf8')).toBe(content);
        expect(() => readDraft(root, String(draft_id))).toThrow(); // removed once applied

        const other = await run('start_draft', { summary: 't' });
        await run('edit_draft_file', { draft_id: other.draft_id, path: 'src/hello.ts', edits: [{ find: 'hi ', replace: 'hello ' }] });
        await run('run_draft_checks', { draft_id: other.draft_id });
        writeFileSync(join(root, 'src/hello.ts'), 'export const hello = () => "changed meanwhile";\n');
        expect(String((await run('apply_code_change', { summary: 't', draft_id: other.draft_id })).reason)).toMatch(/changed in the repo since the draft started/);
      } finally {
        delete process.env.DEXTR_ROOT;
        done();
      }
    },
    300_000,
  );
});
