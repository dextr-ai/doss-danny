import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkEnv, checkPath, deleteRepoFile, editRepoFile, listRepoFiles, lockedByFrontmatter, readRepoFile, writeKind, writeRepoFile } from '../src/doss/repo.js';

describe('DOSS path policy', () => {
  it('lets DOSS write hotel config, prompt sections, KB, code, tests, PMS capabilities and skills', () => {
    for (const p of ['hotels/resnexus-19175/facts.yaml', 'hotels/resnexus-19175/topics/90-arrival/prompt-early-checkin.md', 'hotels/new-hotel/topics/10-parking/kb.md', 'src/danny/tools.ts', 'test/rules.test.ts', 'pms/resnexus/capabilities.yaml', 'doss-skills/builtin/x/SKILL.md'])
      expect(checkPath(p, 'write')).toMatchObject({ ok: true });
  });
  it('refuses locked base, dependencies, secrets, data, git internals and escapes', () => {
    // Shared base sections are writable only as code (approved), never as hotel config.
    expect(checkPath('hotels/_base/prompt/10-identity.md', 'write')).toMatchObject({ ok: true });
    expect(writeKind('hotels/_base/prompt/10-identity.md')).toBe('code');
    for (const p of ['hotels/_base/hotel.yaml', 'hotels/_base/prompt/x/y.md', 'package.json', 'pnpm-lock.yaml', '.env', 'src/.env.local', 'data/danny.db', '.git/config', 'node_modules/x/index.js', 'src/doss/.mastra/output/index.mjs', '../outside.txt', 'src/../../x', '/etc/passwd', 'C:/x'])
      expect(checkPath(p, 'write').ok).toBe(false);
    for (const p of ['.env', 'data/danny.db', '.git/HEAD', 'node_modules/a', '../x']) expect(checkPath(p, 'read').ok).toBe(false);
    expect(checkPath('package.json', 'read')).toMatchObject({ ok: true }); // readable, not writable
    expect(checkPath('hotels/_base/prompt/10-identity.md', 'read')).toMatchObject({ ok: true });
  });
  it('treats editable: false frontmatter as locked', () => {
    expect(lockedByFrontmatter('hotels/h/topics/20-x/prompt.md', '---\nid: x\neditable: false\n---\nhi')).toBe(true);
    expect(lockedByFrontmatter('hotels/h/topics/20-x/kb-y.md', '---\nid: y\neditable: false\n---\nhi')).toBe(true);
    expect(lockedByFrontmatter('hotels/h/topics/20-x/prompt.md', '---\nid: x\n---\nhi')).toBe(false);
    expect(lockedByFrontmatter('hotels/h/topics/20-x/sop.md', '---\neditable: false\n---\nhi')).toBe(false);
    expect(lockedByFrontmatter('src/a.ts', '---\neditable: false\n---')).toBe(false);
  });
});

describe('DOSS file operations', () => {
  const repo = () => {
    const root = mkdtempSync(join(tmpdir(), 'doss-repo-'));
    mkdirSync(join(root, 'hotels/h/topics/20-locked'), { recursive: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'hotels/h/topics/20-locked/prompt.md'), '---\nid: locked\neditable: false\n---\nDo not touch');
    writeFileSync(join(root, 'src/a.ts'), 'export const a = 1;\nexport const b = 1;\n');
    writeFileSync(join(root, '.env'), 'SECRET=1');
    return root;
  };

  it('writes, edits uniquely, deletes, and refuses locked files', () => {
    const root = repo();
    expect(writeRepoFile(root, 'src/new.ts', 'export {}')).toEqual({ rel: 'src/new.ts', created: true });
    expect(readFileSync(join(root, 'src/new.ts'), 'utf8')).toBe('export {}\n');
    expect(() => editRepoFile(root, 'src/a.ts', '= 1;', '= 2;')).toThrow(/appears 2 times/);
    editRepoFile(root, 'src/a.ts', 'export const b = 1;', 'export const b = 2;');
    expect(readFileSync(join(root, 'src/a.ts'), 'utf8')).toContain('export const b = 2;');
    expect(() => writeRepoFile(root, 'hotels/h/topics/20-locked/prompt.md', 'changed')).toThrow(/editable: false/);
    expect(() => deleteRepoFile(root, 'hotels/h/topics/20-locked/prompt.md')).toThrow(/editable: false/);
    expect(() => writeRepoFile(root, 'hotels/h/topics/20-locked/prompt-new.md', '---\nid: new\neditable: false\n---\nx')).toThrow(/only the Dextr team locks/);
    expect(() => writeRepoFile(root, 'hotels/h/topics/30-pets/sop.md', '# Pets\nNo pets.')).toThrow(/starts with its frontmatter/);
    expect(writeRepoFile(root, 'hotels/h/topics/30-pets/sop.md', '---\ntitle: Pets\n---\nNo pets.').created).toBe(true);
    deleteRepoFile(root, 'src/new.ts');
    expect(existsSync(join(root, 'src/new.ts'))).toBe(false);
  });

  it('never reads or lists secrets', () => {
    const root = repo();
    expect(() => readRepoFile(root, '.env')).toThrow(/off limits/);
    expect(listRepoFiles(root)).not.toContain('.env');
    expect(listRepoFiles(root)).toContain('src/a.ts');
  });
});

describe('check environment', () => {
  it('passes no secrets to checks that run DOSS-written code', () => {
    const env = checkEnv({ PATH: '/bin', HOME: '/h', ANTHROPIC_API_KEY: 'x', VAPI_API_KEY: 'y', DOSS_API_KEY: 'z', RESNEXUS_PASSWORD: 'p' });
    expect(env).toEqual({ PATH: '/bin', HOME: '/h', CI: '1', FORCE_COLOR: '0', NO_COLOR: '1' });
  });
});

describe('backups and undo', () => {
  it('backs up each change and undoes them newest first, including created files', async () => {
    const { backupFile, undoLast, recentChanges, unifiedDiff } = await import('../src/doss/repo.js');
    const root = mkdtempSync(join(tmpdir(), 'doss-undo-'));
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src/a.ts'), 'v1\n');

    backupFile(root, 'src/a.ts', 'v1\n');
    writeFileSync(join(root, 'src/a.ts'), 'v2\n');
    backupFile(root, 'src/a.ts', 'v2\n');
    writeFileSync(join(root, 'src/a.ts'), 'v3\n');
    backupFile(root, 'src/new.ts', null);
    writeFileSync(join(root, 'src/new.ts'), 'new\n');

    expect(recentChanges(root).map((c) => c.path)).toEqual(['src/new.ts', 'src/a.ts', 'src/a.ts']);
    expect(undoLast(root, 'src/new.ts').restored).toBe('removed (DOSS created it)');
    expect(existsSync(join(root, 'src/new.ts'))).toBe(false);
    undoLast(root, 'src/a.ts');
    expect(readFileSync(join(root, 'src/a.ts'), 'utf8')).toBe('v2\n');
    undoLast(root, 'src/a.ts');
    expect(readFileSync(join(root, 'src/a.ts'), 'utf8')).toBe('v1\n');
    expect(() => undoLast(root, 'src/a.ts')).toThrow(/No DOSS change/);
    expect(() => undoLast(root, '.env')).toThrow(/off limits/);

    const d = unifiedDiff('src/a.ts', 'one\ntwo\n', 'one\nthree\n');
    expect(d).toContain('-two');
    expect(d).toContain('+three');
    expect(unifiedDiff('src/a.ts', 'same\n', 'same\n')).toBe('');
  });
});

describe('review fixes: path policy', () => {
  it('refuses case variants and symlinks to denied files', async () => {
    const { symlinkSync } = await import('node:fs');
    const root = mkdtempSync(join(tmpdir(), 'doss-case-'));
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, '.env'), 'SECRET=1');
    symlinkSync('../.env', join(root, 'src/link.ts'));
    for (const p of ['.ENV', '.Env.local', 'DATA/x.db', '.GIT/config', 'Node_Modules/a']) expect(checkPath(p, 'read').ok).toBe(false);
    expect(() => readRepoFile(root, 'src/link.ts')).toThrow(/link/);
    expect(() => writeRepoFile(root, 'src/link.ts', 'x')).toThrow(/link/);
  });
});

describe('review fixes: DOSS write tools', () => {
  it('keeps code out of direct writes and out of undrafted code changes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'doss-tools-'));
    mkdirSync(join(root, 'hotels', '_base'), { recursive: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src/a.ts'), 'export const a = 1;\n');
    process.env.DEXTR_ROOT = root;
    try {
      const { dossTools } = await import('../src/doss/tools.js');
      expect('write_file' in dossTools).toBe(false); // hotel files change only through update_hotel (BAML)
      // Code only goes live through a draft whose checks passed (test/drafts.test.ts), never as direct changes.
      const direct2 = (await dossTools.apply_code_change.execute!({ summary: 't', changes: [{ op: 'write', path: 'src/b.ts', content: 'export const b = 2;' }] }, {} as never)) as { applied: boolean; reason: string };
      expect(direct2).toMatchObject({ applied: false });
      expect(direct2.reason).toMatch(/draft/);
      expect(existsSync(join(root, 'src/b.ts'))).toBe(false);
    } finally {
      delete process.env.DEXTR_ROOT;
    }
  });
});

describe('review fixes: hotel files DOSS may write directly', () => {
  it('allows only hotel config, SOP, prompt and KB files; anything else in a hotel folder is refused', () => {
    for (const p of ['hotels/h/hotel.yaml', 'hotels/h/rules.yaml', 'hotels/h/topics/20-pets/sop.md', 'hotels/h/topics/20-pets/prompt.md', 'hotels/h/topics/20-pets/kb-rv-pets.md', 'hotels/h/topics/100-win-back/kb.md'])
      expect(checkPath(p, 'write')).toMatchObject({ ok: true });
    for (const p of ['hotels/h/notes.test.mjs', 'hotels/h/topics/20-pets/x.test.ts', 'hotels/h/topics/20-pets/sop.test.js', 'hotels/h/SOP.md', 'hotels/h/other.yaml', 'hotels/h/topics/20-pets/sub/kb.md', 'hotels/h/topics/pets/sop.md', 'hotels/h/topics/20-pets/notes.md'])
      expect(checkPath(p, 'write').ok).toBe(false);
  });

  it('refuses the old flat prompt/, kb/ and sop/ files as hotel config', () => {
    for (const p of ['hotels/h/prompt/64-pets.md', 'hotels/h/kb/03-pets.md', 'hotels/h/sop/20-pets.md']) {
      expect(writeKind(p)).toBe('code');
      expect(checkPath(p, 'write').ok).toBe(false);
    }
  });

  it('keeps hotel.yaml (the PMS gate) out of update_hotel, flags Vapi syncs, undoes hotel files, and code only with approval', async () => {
    const { cpSync } = await import('node:fs');
    const { jsonEditor } = await import('./helpers.js');
    const repo = join(import.meta.dirname, '..');
    const root = mkdtempSync(join(tmpdir(), 'doss-pms-'));
    (await import('./helpers.js')).copyFixtureHotels(root);
    cpSync(join(repo, 'pms'), join(root, 'pms'), { recursive: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src/a.ts'), 'export const a = 1;\n');
    process.env.DEXTR_ROOT = root;
    try {
      const { dossTools: own, hotelWriteTools, setHotelEditor } = await import('../src/doss/tools.js');
      setHotelEditor(jsonEditor);
      const dossTools = { ...own, ...hotelWriteTools };
      const run = (t: keyof typeof dossTools, a: object) => (dossTools[t].execute as (a: object, c: never) => Promise<Record<string, unknown>>)(a, {} as never);
      const H = 'resnexus-19175';

      // No edit kind writes hotel.yaml; a new hotel or the pms block only through apply_code_change (approved).
      expect(await run('update_hotel', { hotel: 'new-place', summary: 't', edits: [{ kind: 'facts', target: 'facts', instruction: '{"updates":[],"removals":[]}' }] })).toMatchObject({ applied: false });
      expect(existsSync(join(root, 'hotels/new-place'))).toBe(false);
      expect(dossTools.apply_code_change.requireApproval).toBe(true);

      // A change to Danny's voice prompt says it needs vapi:sync; undo restores it and isn't itself undoable.
      const file = join(root, 'hotels', H, 'topics/85-getting-here/prompt-directions.md');
      const before = readFileSync(file, 'utf8');
      const section = { title: 'Directions', body: 'Give directions only as a reference point: we are near {{facts.location.reference_point}}. The address is {{facts.property.address}}.', used_by: ['voice', 'text'], order: 65, allow_literals: [] };
      const edit = await run('update_hotel', { hotel: H, summary: 't', edits: [{ kind: 'prompt', target: 'directions', instruction: JSON.stringify(section) }], confirm: ['getting-here'] });
      expect(edit).toMatchObject({ applied: true });
      expect(String(edit.phone_agent)).toContain('sync_phone_agent');
      expect(readFileSync(file, 'utf8')).toContain('depends_on: [facts.location.reference_point, facts.property.address]');
      expect(await run('undo_change', { path: `hotels/${H}/topics/85-getting-here/prompt-directions.md` })).toMatchObject({ applied: true });
      expect(readFileSync(file, 'utf8')).toBe(before);
      expect(String((await run('undo_change', { path: `hotels/${H}/topics/85-getting-here/prompt-directions.md` })).reason)).toMatch(/No DOSS change/);

      // A tool's filler line (what Danny says while it runs) is sent to Vapi too: it needs a sync.
      const filler = await run('update_hotel', { hotel: H, summary: 't', edits: [{ kind: 'tools', target: 'tools', instruction: JSON.stringify([{ tool: 'search_knowledge_base', channels: ['voice', 'text'], filler: 'One sec, let me check that for you.' }]) }] });
      expect(filler).toMatchObject({ applied: true });
      expect(String(filler.phone_agent)).toContain('sync_phone_agent');
      expect(await run('undo_change', { path: 'src/a.ts' })).toMatchObject({ applied: false });
      expect(dossTools.undo_code_change.requireApproval).toBe(true);
      setHotelEditor(null);
    } finally {
      delete process.env.DEXTR_ROOT;
    }
  });

  it('compares with what phone calls last got: undoing an unsynced change needs no sync', async () => {
    const { jsonEditor, copyFixtureHotels } = await import('./helpers.js');
    const { recordSynced, phoneAgentNote } = await import('../src/doss/phone-sync.js');
    const root = mkdtempSync(join(tmpdir(), 'doss-synced-'));
    copyFixtureHotels(root);
    (await import('node:fs')).cpSync(join(import.meta.dirname, '..', 'pms'), join(root, 'pms'), { recursive: true });
    process.env.DEXTR_ROOT = root;
    try {
      const { dossTools: own, hotelWriteTools, setHotelEditor } = await import('../src/doss/tools.js');
      setHotelEditor(jsonEditor);
      const dossTools = { ...own, ...hotelWriteTools };
      const run = (t: keyof typeof dossTools, a: object) => (dossTools[t].execute as (a: object, c: never) => Promise<Record<string, unknown>>)(a, {} as never);
      const H = 'resnexus-19175';
      recordSynced(root, H); // phone calls use the hotel as it is now
      expect(existsSync(join(root, '.doss/vapi-synced', H))).toBe(true);

      const section = { title: 'Directions', body: 'We are near {{facts.location.reference_point}}. The address is {{facts.property.address}}.', used_by: ['voice', 'text'], order: 65, allow_literals: [] };
      const edit = await run('update_hotel', { hotel: H, summary: 't', edits: [{ kind: 'prompt', target: 'directions', instruction: JSON.stringify(section) }], confirm: ['getting-here'] });
      expect(edit).toMatchObject({ applied: true });
      expect(String(edit.phone_agent)).toContain('sync_phone_agent');

      const undo = await run('undo_change', { path: `hotels/${H}/topics/85-getting-here/prompt-directions.md` });
      expect(undo).toMatchObject({ applied: true });
      expect(String(undo.phone_agent)).not.toContain('sync_phone_agent');
      expect(String(undo.phone_agent)).toContain('no sync needed');
      setHotelEditor(null);
    } finally {
      delete process.env.DEXTR_ROOT;
    }

    // Without a recorded sync it falls back to before/after; with one, an unchanged prompt can still be behind.
    expect(phoneAgentNote('h', { before: 'a', after: 'b', synced: null })).toContain('sync_phone_agent');
    expect(phoneAgentNote('h', { before: 'a', after: 'a', synced: null })).toBe('Live on the next call.');
    expect(phoneAgentNote('h', { before: 'a', after: 'a', synced: 'z' })).toContain('sync_phone_agent');
  });
});

describe('review fixes (round 2): undo and direct hotel writes', () => {
  it('won’t undo a batch when one of its files was changed again later', async () => {
    const { backupFile, undoPlan } = await import('../src/doss/repo.js');
    const root = mkdtempSync(join(tmpdir(), 'doss-undo-'));
    mkdirSync(join(root, 'hotels/h/topics/10-x'), { recursive: true });
    backupFile(root, 'hotels/h/topics/10-x/sop.md', 'v0', 'B1');
    backupFile(root, 'hotels/h/rules.yaml', 'r0', 'B1');
    expect(undoPlan(root, 'hotels/h/topics/10-x/sop.md')).toHaveLength(2);
    backupFile(root, 'hotels/h/rules.yaml', 'r1'); // a later change to one of the batch's files
    expect(() => undoPlan(root, 'hotels/h/topics/10-x/sop.md')).toThrow(/changed again later/);
    expect(undoPlan(root, 'hotels/h/rules.yaml')).toHaveLength(1); // the later change itself can still be undone
  });

  it('apply_code_change writes only hotel.yaml or a new hotel, and puts back a new hotel that doesn’t load', async () => {
    const { cpSync } = await import('node:fs');
    const repo = join(import.meta.dirname, '..');
    const root = mkdtempSync(join(tmpdir(), 'doss-direct-'));
    (await import('./helpers.js')).copyFixtureHotels(root);
    cpSync(join(repo, 'pms'), join(root, 'pms'), { recursive: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    process.env.DEXTR_ROOT = root;
    try {
      const { dossTools } = await import('../src/doss/tools.js');
      const run = (a: object) => (dossTools.apply_code_change.execute as (a: object, c: never) => Promise<Record<string, unknown>>)(a, {} as never);
      const rules = join(root, 'hotels/resnexus-19175/rules.yaml');
      const before = readFileSync(rules, 'utf8');
      const out = await run({ summary: 't', changes: [{ op: 'write', path: 'hotels/resnexus-19175/rules.yaml', content: 'pets: {}\n' }] });
      expect(out).toMatchObject({ applied: false });
      expect(String(out.reason)).toMatch(/update_hotel/);
      expect(readFileSync(rules, 'utf8')).toBe(before);
      const broken = await run({ summary: 't', changes: [{ op: 'write', path: 'hotels/new-inn/hotel.yaml', content: 'slug: new-inn\n' }] });
      expect(broken).toMatchObject({ applied: false });
      expect(existsSync(join(root, 'hotels/new-inn'))).toBe(false);
    } finally {
      delete process.env.DEXTR_ROOT;
    }
  });
});

describe('review fixes (round 3): direct hotel writes that fail', () => {
  it('leaves no folder and no undo entry behind when a batch is put back', async () => {
    const { cpSync } = await import('node:fs');
    const repo = join(import.meta.dirname, '..');
    const root = mkdtempSync(join(tmpdir(), 'doss-direct3-'));
    (await import('./helpers.js')).copyFixtureHotels(root);
    cpSync(join(repo, 'pms'), join(root, 'pms'), { recursive: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    process.env.DEXTR_ROOT = root;
    try {
      const { dossTools } = await import('../src/doss/tools.js');
      const { recentChanges } = await import('../src/doss/repo.js');
      const run = (a: object) => (dossTools.apply_code_change.execute as (a: object, c: never) => Promise<Record<string, unknown>>)(a, {} as never);
      // Fails part-way (editing a file that doesn't exist).
      expect(await run({ summary: 't', changes: [{ op: 'write', path: 'hotels/newx/hotel.yaml', content: 'slug: newx\n' }, { op: 'edit', path: 'hotels/newx/facts.yaml', find: 'a', replace: 'b' }] })).toMatchObject({ applied: false });
      expect(existsSync(join(root, 'hotels/newx'))).toBe(false);
      // Fails validation.
      const hotelYaml = join(root, 'hotels/resnexus-19175/hotel.yaml');
      expect(await run({ summary: 't', changes: [{ op: 'write', path: 'hotels/resnexus-19175/hotel.yaml', content: 'slug: resnexus-19175\n' }] })).toMatchObject({ applied: false });
      expect(readFileSync(hotelYaml, 'utf8')).toContain('business_id');
      expect(recentChanges(root)).toEqual([]);
    } finally {
      delete process.env.DEXTR_ROOT;
    }
  });
});

describe('requests for the Dextr team', () => {
  it('files a request and lists it, so DOSS never says it passed something on without doing it', async () => {
    const { randomUUID } = await import('node:crypto');
    process.env.DANNY_DB_URL = `file:${join(tmpdir(), `doss-tickets-${randomUUID()}.db`)}`;
    try {
      const { dossTools } = await import('../src/doss/tools.js');
      const run = (t: keyof typeof dossTools, a: object) => (dossTools[t].execute as (a: object, c: never) => Promise<Record<string, unknown>>)(a, {} as never);
      const filed = await run('request_dextr_team', { hotel: 'resnexus-19175', summary: 'Door codes for all guests', details: 'ResNexus can’t list arrivals.', requester: 'owner' });
      expect(filed).toMatchObject({ filed: true, request_id: expect.any(Number) });
      expect(((await run('list_dextr_requests', { hotel: 'resnexus-19175' })).requests as { summary: string; status: string }[])[0]).toMatchObject({ summary: 'Door codes for all guests', status: 'open' });
    } finally {
      delete process.env.DANNY_DB_URL;
    }
  });
});
