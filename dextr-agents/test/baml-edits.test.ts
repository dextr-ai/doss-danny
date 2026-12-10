import { describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';
import { dependsOn, editTopLevel } from '../src/doss/baml-edits.js';

const FILE = `# Rules header comment
pets:
  base: { allowed: false }
# Refund tiers by days before arrival
cancellation:
  tiers:
    - { min_days_before: 30, outcome: refund, fee: 35 }
    - { min_days_before: 0, outcome: none }
transfer:
  rules:
    - { start: "09:00", end: "18:00" }
  blackout_dates: ["2026-12-25"]
`;

describe('editTopLevel: YAML written back with the smallest change', () => {
  it('re-renders only the edited key, keeping comments, quoting and one-line items', () => {
    const out = editTopLevel(FILE, 'transfer', (d) => d.setIn(['transfer', 'rules', 0, 'start'], '10:00'));
    const changed = out.split('\n').filter((l) => !FILE.split('\n').includes(l));
    expect(changed).toEqual(['    - { start: "10:00", end: "18:00" }']);
    expect(parseDocument(out).toJSON().transfer.blackout_dates).toEqual(['2026-12-25']);
  });

  it('quotes new values that look like times, dates or numbers', () => {
    const added = editTopLevel(FILE, 'transfer', (d) => {
      const rules = d.getIn(['transfer', 'rules'], true) as { items: unknown[] };
      rules.items.push(d.createNode({ start: '14:00', end: '20:00', phone: '+13855550102', note: 'Mike' }));
    });
    expect(added).toContain('start: "14:00"');
    expect(added).toContain('phone: "+13855550102"');
    expect(added).toContain('note: Mike');
    expect(parseDocument(added).toJSON().transfer.rules[1]).toEqual({ start: '14:00', end: '20:00', phone: '+13855550102', note: 'Mike' });
  });

  it('keeps the comment above the next key with that key, adds new keys at the end, deletes keys', () => {
    const edited = editTopLevel(FILE, 'pets', (d) => d.setIn(['pets', 'base', 'allowed'], true));
    expect(edited).toContain('# Refund tiers by days before arrival\ncancellation:');
    expect(editTopLevel(FILE, 'occupancy', (d) => d.set('occupancy', { child_age_max: 12 }))).toMatch(/blackout_dates: \["2026-12-25"\]\noccupancy:\n {2}child_age_max: 12\n$/);
    const gone = editTopLevel(FILE, 'cancellation', (d) => d.delete('cancellation'));
    expect(parseDocument(gone).toJSON()).not.toHaveProperty('cancellation');
    expect(gone).toContain('# Rules header comment\npets:');
  });

  it('leaves brackets inside quoted text alone when matching the list style', () => {
    const out = editTopLevel(FILE, 'pets', (d) => d.setIn(['pets', 'note'], 'see [ the map ]'));
    expect(parseDocument(out).toJSON().pets.note).toBe('see [ the map ]');
    for (const text of ['Rooms - [ pet ] ok', 'Note:[ x ]', "Say '[ one ]' sec"]) {
      const flow = editTopLevel(FILE, 'pets', (d) => {
        const n = d.createNode({ description: "Guest's add-on", filler: text });
        (n as { flow?: boolean }).flow = true;
        d.setIn(['pets'], n);
      });
      expect(parseDocument(flow).toJSON().pets.filler).toBe(text);
    }
    const days = editTopLevel(FILE, 'transfer', (d) => d.setIn(['transfer', 'rules', 0, 'days'], ['mon', 'tue']));
    expect(days).toContain('    - { start: "09:00", end: "18:00", days: [mon, tue] }');
    expect(days).toContain('  blackout_dates: ["2026-12-25"]');
  });
});

describe('dependsOn', () => {
  it('lists facts and rules references and the tools a text names, once each', () => {
    expect(dependsOn('Call {{facts.a.b}} then {{ rules.c }} and {{facts.a.b}}; use check_availability.')).toEqual(['facts.a.b', 'rules.c', 'tool.check_availability']);
  });
});

describe('renderHotelEdits (review fixes)', () => {
  async function copy() {
    const { cpSync, mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const repo = join(import.meta.dirname, '..');
    const root = mkdtempSync(join(tmpdir(), 'baml-edits-'));
    (await import('./helpers.js')).copyFixtureHotels(root);
    cpSync(join(repo, 'pms'), join(root, 'pms'), { recursive: true });
    return { root, sop: join(root, 'hotels/resnexus-19175/topics/75-amenities/sop.md') };
  }
  const topic = JSON.stringify({ title: 'Amenities and the lake', body: '- Hot tub open {{facts.amenities.hot_tub_hours}}.', not_live_yet: [], danny_reads: true });

  it('keeps the owner’s private notes (HTML comments) through an edit', async () => {
    const { readFileSync, writeFileSync } = await import('node:fs');
    const { jsonEditor } = await import('./helpers.js');
    const { renderHotelEdits } = await import('../src/doss/baml-edits.js');
    const { root, sop } = await copy();
    writeFileSync(sop, readFileSync(sop, 'utf8') + '\n<!-- plumber Joe 555-0100 for the hot tub -->\n');
    const [change] = await renderHotelEdits(root, 'resnexus-19175', [{ kind: 'sop', target: 'amenities', instruction: topic }], jsonEditor);
    const sopChange = change.path.endsWith('/75-amenities/sop.md') ? change : undefined;
    expect(sopChange?.content).toContain('<!-- plumber Joe 555-0100 for the hot tub -->');
    expect(sopChange?.content).toMatch(/^---\ntitle: Amenities and the lake\nsynced: [0-9a-f]{12}\n---\n/);
  });

  it('a KB edit keeps the file’s sample and allow_literals', async () => {
    const { readFileSync, writeFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { jsonEditor } = await import('./helpers.js');
    const { renderHotelEdits } = await import('../src/doss/baml-edits.js');
    const { root } = await copy();
    const file = join(root, 'hotels/resnexus-19175/topics/75-amenities/kb-wifi.md');
    writeFileSync(file, readFileSync(file, 'utf8').replace('sample: true\n', 'sample: true\nallow_literals: [24/7]\n'));
    const [change] = await renderHotelEdits(root, 'resnexus-19175', [{ kind: 'kb', target: 'wifi', instruction: JSON.stringify({ title: 'WiFi', body: '- Ask at the front desk, 24/7.' }) }], jsonEditor);
    expect(change.content).toContain('sample: true\n');
    expect(change.content).toContain('allow_literals: [24/7]\n');
  });

  it('puts files in topic folders: a new KB topic names its topic, a new SOP topic gets the next folder, a topic deletes as a whole', async () => {
    const { jsonEditor } = await import('./helpers.js');
    const { renderHotelEdits } = await import('../src/doss/baml-edits.js');
    const { root } = await copy();
    const H = 'resnexus-19175';
    const kb = JSON.stringify({ title: 'Sauna', body: '- Ask at the front desk.' });
    const paths = (changes: { path: string; content: string | null }[]) => changes.map((c) => `${c.path}${c.content === null ? ' (deleted)' : ''}`).sort();

    // A new KB topic in an existing topic: kb-<id>.md in its folder, last in the KB index.
    const [inTopic] = await renderHotelEdits(root, H, [{ kind: 'kb', target: 'amenities/sauna', instruction: kb }], jsonEditor);
    expect(inTopic.path).toBe(`hotels/${H}/topics/75-amenities/kb-sauna.md`);
    expect(inTopic.content).toContain('id: sauna\ntitle: Sauna\norder: 26\n');

    // Without a topic, or naming one that doesn't exist, it's refused.
    await expect(renderHotelEdits(root, H, [{ kind: 'kb', target: 'sauna', instruction: kb }], jsonEditor)).rejects.toThrow(/<topic>\/sauna/);
    await expect(renderHotelEdits(root, H, [{ kind: 'prompt', target: 'sauna', instruction: '{}' }], jsonEditor)).rejects.toThrow(/belongs to an SOP topic/);
    await expect(renderHotelEdits(root, H, [{ kind: 'kb', target: 'spa/sauna', instruction: kb }], jsonEditor)).rejects.toThrow(/no SOP topic "spa"/);

    // A new SOP topic: the next folder in steps of 5 (the fixture's last is 90), with the topic's own kb.md.
    const sop = JSON.stringify({ title: 'Sauna', body: 'We have a sauna.', not_live_yet: [], danny_reads: true });
    const created = await renderHotelEdits(root, H, [{ kind: 'kb', target: 'sauna/sauna', instruction: kb }, { kind: 'sop', target: 'sauna', instruction: sop }], jsonEditor);
    expect(paths(created)).toEqual([`hotels/${H}/topics/95-sauna/kb.md`, `hotels/${H}/topics/95-sauna/sop.md`]);

    // Deleting: one file by id, or a whole topic folder.
    // (The topic's "Linked files" no longer lists it.)
    expect(paths(await renderHotelEdits(root, H, [{ kind: 'delete', target: 'kb/wifi', instruction: '' }], jsonEditor))).toEqual([`hotels/${H}/topics/75-amenities/kb-wifi.md (deleted)`, `hotels/${H}/topics/75-amenities/sop.md`]);
    const whole = paths(await renderHotelEdits(root, H, [{ kind: 'delete', target: 'sop/pets', instruction: '' }], jsonEditor));
    expect(whole).toEqual([`hotels/${H}/topics/20-pets/kb.md (deleted)`, `hotels/${H}/topics/20-pets/prompt.md (deleted)`, `hotels/${H}/topics/20-pets/sop.md (deleted)`]);
  });

  it('refuses to write back a file that changed while the model was working', async () => {
    const { readFileSync, writeFileSync } = await import('node:fs');
    const { jsonEditor } = await import('./helpers.js');
    const { renderHotelEdits } = await import('../src/doss/baml-edits.js');
    const { root, sop } = await copy();
    const racing = { ...jsonEditor, EditSopTopic: async (i: string) => (writeFileSync(sop, readFileSync(sop, 'utf8') + '\nAnother owner’s change.\n'), JSON.parse(i)) };
    await expect(renderHotelEdits(root, 'resnexus-19175', [{ kind: 'sop', target: 'amenities', instruction: topic }], racing as typeof jsonEditor)).rejects.toThrow(/changed while this edit/);
  });

  it('writes a new list in the same one-line style as the lists beside it', async () => {
    const { readFileSync, writeFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { jsonEditor } = await import('./helpers.js');
    const { renderHotelEdits } = await import('../src/doss/baml-edits.js');
    const { root } = await copy();
    const file = join(root, 'hotels/resnexus-19175/rules.yaml');
    writeFileSync(file, readFileSync(file, 'utf8').replace('  weekdays:\n    - { days: [fri], nights: 2, below_minimum: refuse }\n', ''));
    const minStay = { default_nights: 1, below_minimum: 'take_message', ranges: [{ from: '2026-12-24', to: '2026-12-31', nights: 2, note: 'Holiday week' }], weekdays: [{ days: ['fri'], nights: 2, below_minimum: 'refuse' }] };
    const [rules] = await renderHotelEdits(root, 'resnexus-19175', [{ kind: 'setting', target: 'min_stay', instruction: JSON.stringify(minStay) }], jsonEditor);
    expect(rules.content).toContain('  weekdays:\n    - { days: [fri], nights: 2, below_minimum: refuse }\n');
  });

  it('skips removing a fact that isn’t there instead of failing the whole change', async () => {
    const { jsonEditor } = await import('./helpers.js');
    const { renderHotelEdits } = await import('../src/doss/baml-edits.js');
    const { root } = await copy();
    const out = await renderHotelEdits(root, 'resnexus-19175', [{ kind: 'facts', target: 'facts', instruction: JSON.stringify({ updates: [{ path: 'wifi.network', value: 'Lakeside-Guests' }], removals: ['parking.fee', 'wifi.nope'] }) }], jsonEditor);
    expect(out.map((c) => c.path)).toEqual(['hotels/resnexus-19175/facts.yaml']);
    expect(out[0].content).toContain('network: Lakeside-Guests');
  });
});
