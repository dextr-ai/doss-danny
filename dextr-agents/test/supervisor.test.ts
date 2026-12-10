import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { copyFixtureHotels, jsonEditor } from './helpers.js';

// DOSS's MCP client, stood in: one stack read, one stack-looking write, one call-data read and one write.
vi.mock('../src/doss/mastra/mcp.js', () => ({
  mcp: {
    listTools: async () => ({
      stack_show_topic: { id: 'show_topic', mcp: { annotations: { readOnlyHint: true } } },
      stack_rewrite: { id: 'rewrite', mcp: { annotations: { readOnlyHint: false } } },
      dextr_call_insights: { id: 'call_insights', mcp: { annotations: { readOnlyHint: true } } },
      dextr_complete_task: { id: 'complete_task', mcp: { annotations: { readOnlyHint: false, destructiveHint: false } } },
    }),
  },
}));

const { subagents, dossOwnTools } = await import('../src/doss/mastra/agents/supervisor.js');
const { draftWriteTools } = await import('../src/doss/draft-tools.js');
const { repoReadTools, setHotelEditor } = await import('../src/doss/tools.js');
const { SUBAGENT_IDS } = await import('../src/doss/subagents.js');
const P = await import('../src/doss/proposals.js');

type Run = (a: object, c: never) => Promise<Record<string, unknown>>;
const run = (t: { execute?: unknown }, a: object) => (t.execute as Run)(a, {} as never);
const H = 'resnexus-19175';

describe('DOSS as a supervisor: who has which tools', () => {
  it('DOSS has no update_hotel and no draft writes; it applies proposals and approved steps', async () => {
    const tools = dossOwnTools({ stack_show_topic: {} }) as Record<string, { requireApproval?: boolean }>;
    expect(tools.update_hotel).toBeUndefined();
    for (const t of Object.keys(draftWriteTools)) expect(t in tools, t).toBe(false);
    for (const t of ['apply_change', 'ask_user', 'undo_change', 'request_dextr_team', 'read_draft_file', 'recent_changes', 'list_files', 'read_file', 'search_files', 'stack_show_topic']) expect(t in tools, t).toBe(true);
    expect(tools.apply_code_change.requireApproval).toBe(true);
    expect(tools.sync_phone_agent.requireApproval).toBe(true);
    expect(tools.apply_change.requireApproval).toBeFalsy(); // the owner's yes in the chat comes first (instructions)
  });

  it('delegates to the planner, the four hotel editors, the coder, the reviewer and the researcher', () => {
    expect(Object.keys(subagents).sort()).toEqual(['coder', 'kb-editor', 'planner', 'prompt-editor', 'researcher', 'reviewer', 'settings-editor', 'sop-editor']);
    expect(Object.values(subagents).map((a) => a.id).sort()).toEqual(Object.values(SUBAGENT_IDS).sort());
  });

  it('each hotel editor has only propose_edits, limited to its kinds', async () => {
    for (const key of ['sop-editor', 'settings-editor', 'prompt-editor', 'kb-editor'] as const) {
      expect(Object.keys(await subagents[key].listTools()), key).toEqual(['propose_edits']);
      expect(subagents[key].hasOwnWorkspace()).toBe(false);
    }
    expect(P.ownerOf({ kind: 'facts', target: 'facts' })).toBe('settings-editor');
    expect(P.ownerOf({ kind: 'delete', target: 'kb/wifi' })).toBe('kb-editor');
    expect(P.ownerOf({ kind: 'delete', target: 'sop/pets' })).toBe('sop-editor');
    expect(P.outOfScope('kb-editor', [{ kind: 'kb', target: 'wifi' }, { kind: 'facts', target: 'facts' }, { kind: 'delete', target: 'prompt/x' }])).toEqual([
      { kind: 'facts', target: 'facts' },
      { kind: 'delete', target: 'prompt/x' },
    ]);
  });

  it('the planner only reads: the repo and the stack server’s read-only tools', async () => {
    expect(Object.keys(await subagents.planner.listTools()).sort()).toEqual([...Object.keys(repoReadTools), 'stack_show_topic'].sort());
    expect(Object.keys(await subagents.researcher.listTools()).sort()).toEqual(['dextr_call_insights', 'stack_show_topic']);
  });
});

describe('lint errors another editor’s part will fix', () => {
  it('are "waiting" only while that editor hasn’t proposed; everything else is a failure', () => {
    const missingFact = 'topics/95-sauna/sop.md: unknown value {{facts.sauna.hours}}';
    const typed = 'topics/95-sauna/kb.md: literal "$25" in the text';
    expect(P.sortErrors([missingFact, typed], 'sop-editor', ['sop-editor'])).toEqual({ failures: [typed], waiting: [{ editor: 'settings-editor', kinds: P.EDITOR_KINDS['settings-editor'], error: missingFact }] });
    expect(P.sortErrors([missingFact], 'sop-editor', ['sop-editor', 'settings-editor']).failures).toEqual([missingFact]); // proposed, still broken
    expect(P.sortErrors([missingFact], 'settings-editor', ['settings-editor']).failures).toEqual([missingFact]); // its own part
    expect(P.fixedBy('rules.yaml sets pets, but no SOP topic shows it: add {{explain.pets}}')).toBe('sop-editor');
    expect(P.fixedBy("topics/20-pets/sop.md: this topic's files changed since DOSS last confirmed them")).toBe('sop-editor');
  });
});

describe('propose, then apply once', () => {
  let root: string;
  let hotelDir: string;
  /** Every file of the hotel with its content, to show proposing never writes it. */
  const snapshot = () => {
    const out: Record<string, string> = {};
    const walk = (d: string) => {
      for (const f of readdirSync(d)) {
        const p = join(d, f);
        if (statSync(p).isDirectory()) walk(p);
        else out[relative(hotelDir, p)] = readFileSync(p, 'utf8');
      }
    };
    walk(hotelDir);
    return out;
  };
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'doss-proposals-'));
    copyFixtureHotels(root);
    cpSync(join(import.meta.dirname, '..', 'pms'), join(root, 'pms'), { recursive: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    hotelDir = join(root, 'hotels', H);
    process.env.DEXTR_ROOT = root;
    setHotelEditor(jsonEditor);
  });
  afterEach(() => {
    setHotelEditor(null);
    delete process.env.DEXTR_ROOT;
    rmSync(root, { recursive: true, force: true });
  });

  const tool = (e: 'sop-editor' | 'settings-editor' | 'kb-editor') => P.proposeEditsTool(e);
  const facts = { kind: 'facts', target: 'facts', instruction: JSON.stringify({ updates: [{ path: 'sauna.hours', value: '7 to 10 PM' }], removals: [] }) };
  const sop = { kind: 'sop', target: 'sauna', instruction: JSON.stringify({ title: 'Sauna', body: 'Our sauna is open {{facts.sauna.hours}}.', not_live_yet: [], danny_reads: true }) };
  const kb = (body: string) => ({ kind: 'kb', target: 'sauna/sauna', instruction: JSON.stringify({ title: 'Sauna', body }) });

  it('each editor previews the whole change without writing hotels/; apply_change applies it all in one go', async () => {
    const before = snapshot();
    const id = 'lakeside-sauna';

    // The SOP uses a fact nobody has added yet: waiting for the settings editor, not a failure.
    const s1 = await run(tool('sop-editor'), { change_id: id, hotel: H, edits: [sop] });
    expect(s1, JSON.stringify(s1).slice(0, 500)).toMatchObject({ saved: true, status: 'waiting' });
    expect(String(s1.waiting_for)).toMatch(/settings-editor/);

    const k1 = await run(tool('kb-editor'), { change_id: id, hotel: H, edits: [kb('- Open {{facts.sauna.hours}}.')] });
    expect(k1, JSON.stringify(k1).slice(0, 500)).toMatchObject({ saved: true, status: 'waiting' });

    // An editor can't propose another editor's kind.
    const wrong = await run(tool('kb-editor'), { change_id: id, hotel: H, edits: [facts] });
    expect(wrong).toMatchObject({ saved: false, reason: expect.stringMatching(/settings-editor/) });

    const f1 = await run(tool('settings-editor'), { change_id: id, hotel: H, edits: [facts] });
    expect(f1, JSON.stringify(f1).slice(0, 800)).toMatchObject({ saved: true, status: 'ready', waiting_for: [] });
    expect(String(f1.diff)).toContain('topics/95-sauna/kb.md');
    expect(String(f1.diff)).toContain('sauna:');

    // A typed value in the KB answer is the kb editor's own failure: not saved, its earlier proposal stays.
    const bad = await run(tool('kb-editor'), { change_id: id, hotel: H, edits: [kb('- Open {{facts.sauna.hours}}. A session costs $25.')] });
    expect(bad, JSON.stringify(bad).slice(0, 500)).toMatchObject({ saved: false, status: 'failed' });
    expect(String(bad.errors)).toContain('literal "$25"');

    // Nothing reached the hotel; the set holds one proposal per editor.
    expect(snapshot()).toEqual(before);
    expect(Object.keys(P.readProposalSet(root, id)!.proposals).sort()).toEqual(['kb-editor', 'settings-editor', 'sop-editor']);
    // Another hotel can't join the same change.
    expect(await run(tool('sop-editor'), { change_id: id, hotel: 'other-hotel', edits: [sop] })).toMatchObject({ saved: false });

    const applied = await run(P.applyChangeTool, { change_id: id, summary: 'A sauna' });
    expect(applied, JSON.stringify(applied).slice(0, 800)).toMatchObject({ applied: true, change_id: id });
    expect(readFileSync(join(hotelDir, 'topics/95-sauna/kb.md'), 'utf8')).toContain('Open {{facts.sauna.hours}}');
    expect(readFileSync(join(hotelDir, 'facts.yaml'), 'utf8')).toMatch(/sauna:\n {2}hours: 7 to 10 PM/);
    expect(P.readProposalSet(root, id)).toBeNull();
    expect(await run(P.applyChangeTool, { change_id: id, summary: 'again' })).toMatchObject({ applied: false });
  });

  it('apply_change is all or nothing: a broken set changes no file and stays for the editors to fix', async () => {
    const before = snapshot();
    const set = { change_id: 'lakeside-sauna-2', hotel: H, proposals: { 'settings-editor': { edits: [facts], confirm: [], at: '' }, 'sop-editor': { edits: [sop], confirm: [], at: '' }, 'kb-editor': { edits: [kb('- A session costs $25.')], confirm: [], at: '' } } } as never;
    P.writeProposalSet(root, set);
    const r = await run(P.applyChangeTool, { change_id: 'lakeside-sauna-2', summary: 'A sauna' });
    expect(r).toMatchObject({ applied: false });
    expect(snapshot()).toEqual(before);
    expect(existsSync(join(hotelDir, 'topics/95-sauna'))).toBe(false);
    expect(P.readProposalSet(root, 'lakeside-sauna-2')).not.toBeNull();
  });

  it('refuses change ids that could leave the proposals folder', () => {
    for (const id of ['../../hotels/x', 'A B', '']) expect(() => P.readProposalSet(root, id), id).toThrow(/change id/);
  });
});
