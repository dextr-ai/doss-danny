import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { delegationStart, hasSpec, readOnlyTools, STEP_CAPS, SUBAGENT_IDS } from '../src/doss/subagents.js';
import { draftReadTools, draftWriteTools, lineRange, MAX_CHUNK, writeContent } from '../src/doss/draft-tools.js';
import { dossTools } from '../src/doss/tools.js';
import { coder, coderTools } from '../src/doss/mastra/agents/coder.js';
import { reviewer, reviewerTools } from '../src/doss/mastra/agents/reviewer.js';
import { createDraft, discardDraft, readDraft } from '../src/doss/drafts.js';
import { resnexusTools } from '../src/mcp/resnexus.js';
import { dextrTools } from '../src/mcp/dextr.js';
import { stackTools } from '../src/mcp/stack.js';

type Run = (a: object, c: never) => Promise<Record<string, unknown>>;
const run = (t: { execute?: unknown }, a: object) => (t.execute as Run)(a, {} as never);

describe('DOSS subagents: delegation', () => {
  it('caps each subagent’s steps; other delegations go ahead unchanged', () => {
    const spec = 'Spec: pet limit\nPart 1/2: the setting type';
    expect(delegationStart({ primitiveId: SUBAGENT_IDS.coder, prompt: spec })).toEqual({ proceed: true, modifiedMaxSteps: 20 });
    expect(delegationStart({ primitiveId: SUBAGENT_IDS.planner })).toEqual({ proceed: true, modifiedMaxSteps: 20 });
    for (const id of [SUBAGENT_IDS.sopEditor, SUBAGENT_IDS.settingsEditor, SUBAGENT_IDS.promptEditor, SUBAGENT_IDS.kbEditor]) expect(delegationStart({ primitiveId: id })).toEqual({ proceed: true, modifiedMaxSteps: 15 });
    expect(delegationStart({ primitiveId: SUBAGENT_IDS.reviewer })).toEqual({ proceed: true, modifiedMaxSteps: 25 });
    expect(delegationStart({ primitiveId: SUBAGENT_IDS.researcher })).toEqual({ proceed: true, modifiedMaxSteps: 25 });
    expect(delegationStart({ primitiveId: 'someone-else' })).toEqual({ proceed: true });
    expect(coder.id).toBe(SUBAGENT_IDS.coder);
    expect(reviewer.id).toBe(SUBAGENT_IDS.reviewer);
    expect(Object.keys(STEP_CAPS).sort()).toEqual(Object.values(SUBAGENT_IDS).sort());
  });

  it('refuses a coder delegation without a spec, with a reason DOSS can act on', () => {
    for (const prompt of [undefined, '', 'Build a win-back offer for callers who said the price is too high.', 'Specifically, add a setting.']) {
      const r = delegationStart({ primitiveId: SUBAGENT_IDS.coder, prompt });
      expect(r, String(prompt)).toMatchObject({ proceed: false, rejectionReason: expect.stringMatching(/planner/) });
    }
    for (const prompt of ['Spec: win-back\nPart 2/3: the tool', 'Hotel: x\n\n## Spec\nPart 1/2', 'spec part 1/3: setting type'])
      expect(hasSpec(prompt), prompt).toBe(true);
    // Only the coder needs one.
    expect(delegationStart({ primitiveId: SUBAGENT_IDS.reviewer, prompt: 'Review draft abc' })).toMatchObject({ proceed: true });
  });
});

describe('DOSS subagents: tool scoping', () => {
  it('DOSS no longer writes code or hotel files itself, but still reads drafts and applies them with approval', () => {
    expect('draft_code_change' in dossTools).toBe(false);
    expect('update_hotel' in dossTools).toBe(false);
    for (const t of Object.keys(draftWriteTools)) expect(t in dossTools).toBe(false);
    expect('read_draft_file' in dossTools).toBe(true);
    expect(dossTools.apply_code_change.requireApproval).toBe(true);
    expect(dossTools.sync_phone_agent.requireApproval).toBe(true);
  });

  it('the coder has only draft tools: no repo writes, no apply, no hotel edits, no shell or host workspace', async () => {
    expect(Object.keys(coderTools).sort()).toEqual(
      ['delete_draft_file', 'draft_diff', 'edit_draft_file', 'list_draft_files', 'read_draft_file', 'run_draft_checks', 'search_draft', 'start_draft', 'write_draft_file'],
    );
    expect(Object.keys(await coder.listTools()).sort()).toEqual(Object.keys(coderTools).sort());
    expect(coder.hasOwnWorkspace()).toBe(false);
  });

  it('the reviewer only reads', () => {
    expect(Object.keys(reviewerTools).sort()).toEqual(['draft_diff', 'list_draft_files', 'list_files', 'read_draft_file', 'read_file', 'search_draft', 'search_files']);
  });

  it('the researcher gets only tools their MCP server marks read-only', () => {
    const all = { ...resnexusTools, ...dextrTools, ...stackTools, unmarked: { id: 'unmarked' } };
    const reads = readOnlyTools(all as Record<string, { mcp?: { annotations?: { readOnlyHint?: boolean } } }>);
    for (const w of ['create_reservation', 'modify_reservation', 'cancel_reservation', 'set_order_status', 'set_charge_status', 'complete_task', 'reopen_task', 'unmarked']) expect(w in reads).toBe(false);
    for (const r of ['call_insights', 'get_call', 'list_tasks', 'list_payments', 'get_availability', 'show_topic', 'render_sop', 'read_hotel', 'search_kb']) expect(r in reads).toBe(true);
  });
});

describe('DOSS subagents: the coder stays inside its draft', () => {
  let root: string;
  let draft_id: string;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'coder-scope-'));
    mkdirSync(join(root, 'hotels', '_base', 'prompt'), { recursive: true });
    mkdirSync(join(root, 'hotels', 'h'), { recursive: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'hotels', 'h', 'rules.yaml'), 'pets: {}\n');
    writeFileSync(join(root, 'src', 'a.ts'), 'export const a = 1;\n');
    writeFileSync(join(root, '.env'), 'SECRET=x\n');
    process.env.DEXTR_ROOT = root;
    draft_id = createDraft(root, 't').id;
  });
  afterAll(() => {
    discardDraft(root, draft_id);
    delete process.env.DEXTR_ROOT;
    rmSync(root, { recursive: true, force: true });
  });

  it('refuses writes outside code paths: hotel files, secrets, dependencies, outside the draft', async () => {
    const outside = join(root, '..', `escape-${draft_id}.ts`);
    for (const path of ['hotels/h/rules.yaml', '.env', '.env.local', 'node_modules/zod/index.js', 'data/x.db', '../escape.ts', outside, 'package.json', '.doss/drafts/x.json']) {
      const r = await run(draftWriteTools.write_draft_file, { draft_id, path, mode: 'create', content: 'x' });
      expect(r, path).toMatchObject({ ok: false });
    }
    expect(existsSync(outside)).toBe(false);
    expect(await run(draftWriteTools.edit_draft_file, { draft_id, path: 'hotels/h/rules.yaml', edits: [{ find: 'pets', replace: 'x' }] })).toMatchObject({ ok: false, reason: expect.stringMatching(/update_hotel/) });
    expect(await run(draftWriteTools.delete_draft_file, { draft_id, path: 'hotels/h/rules.yaml' })).toMatchObject({ ok: false });
  });

  it('can’t read secrets (never copied into a draft, and refused by path)', async () => {
    const workspace = readDraft(root, draft_id).workspace;
    expect(existsSync(join(workspace, '.env'))).toBe(false);
    await expect(run(draftReadTools.read_draft_file, { draft_id, path: '.env' })).rejects.toThrow(/off limits/);
    await expect(run(draftReadTools.read_draft_file, { draft_id, path: '../../.env' })).rejects.toThrow();
    expect(((await run(draftReadTools.list_draft_files, { draft_id })) as { files: string[] }).files).not.toContain('.env');
  });

  it('writes a long new file in parts and edits it, only in the draft', async () => {
    expect(await run(draftWriteTools.write_draft_file, { draft_id, path: 'src/b.ts', mode: 'append', content: 'x\n' })).toMatchObject({ ok: false });
    expect(await run(draftWriteTools.write_draft_file, { draft_id, path: 'src/b.ts', mode: 'create', content: 'export const b = 1;\n' })).toMatchObject({ ok: true });
    expect(await run(draftWriteTools.write_draft_file, { draft_id, path: 'src/b.ts', mode: 'append', content: 'export const c = 2;\n' })).toMatchObject({ ok: true });
    expect(await run(draftWriteTools.write_draft_file, { draft_id, path: 'src/b.ts', mode: 'create', content: 'x\n' })).toMatchObject({ ok: false });
    expect(await run(draftWriteTools.edit_draft_file, { draft_id, path: 'src/b.ts', edits: [{ find: '= 1', replace: '= 10' }, { find: '= 2', replace: '= 20' }] })).toMatchObject({ ok: true });
    expect(await run(draftReadTools.read_draft_file, { draft_id, path: 'src/b.ts', from_line: 2 })).toMatchObject({ total_lines: 2, content: 'export const c = 20;' });
    expect(existsSync(join(root, 'src', 'b.ts'))).toBe(false); // nothing reached the repo
    const diff = (await run(draftReadTools.draft_diff, { draft_id })) as { files: string[]; checks_passed: boolean };
    expect(diff).toMatchObject({ files: ['src/b.ts'], checks_passed: false });
  });

  it('caps one write or edit, so a whole large file can’t go in one tool call', async () => {
    const big = 'x'.repeat(MAX_CHUNK + 1);
    const invalid = async (t: { inputSchema?: { '~standard': { validate: (v: unknown) => unknown } } }, v: object) => 'issues' in (await (t.inputSchema!['~standard'].validate(v) as object));
    expect(await invalid(draftWriteTools.write_draft_file, { draft_id, path: 'src/c.ts', mode: 'create', content: 'x'.repeat(MAX_CHUNK) })).toBe(false);
    expect(await invalid(draftWriteTools.write_draft_file, { draft_id, path: 'src/c.ts', mode: 'create', content: big })).toBe(true);
    expect(await invalid(draftWriteTools.edit_draft_file, { draft_id, path: 'src/c.ts', edits: [{ find: 'a', replace: big }] })).toBe(true);
  });
});

describe('draft tool helpers', () => {
  it('write modes', () => {
    expect(writeContent('create', null, 'a\n')).toEqual({ content: 'a\n' });
    expect(writeContent('create', 'x', 'a\n')).toHaveProperty('reason');
    expect(writeContent('append', 'a\n', 'b\n')).toEqual({ content: 'a\nb\n' });
    expect(writeContent('append', null, 'b\n')).toHaveProperty('reason');
    expect(writeContent('replace', 'old', 'new\n')).toEqual({ content: 'new\n' });
  });

  it('line ranges', () => {
    expect(lineRange('a\nb\nc\n', 2, 3)).toEqual({ total_lines: 3, from_line: 2, to_line: 3, content: 'b\nc' });
    expect(lineRange('a\nb', undefined, 9)).toEqual({ total_lines: 2, from_line: 1, to_line: 2, content: 'a\nb' });
  });
});
