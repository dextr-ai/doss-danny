import { describe, expect, it } from 'vitest';
import { loadHotel } from '../src/hotelkit/load.js';
import { buildSystemPrompt, promptWithSources } from '../src/hotelkit/prompt.js';
import { findTopic, formatPromptWithSources, formatTopicList, formatTopicView, topicSummaries, topicView } from '../src/hotelkit/topics.js';
import type { HotelBundle } from '../src/hotelkit/schema.js';
import { stackTools } from '../src/mcp/stack.js';
import { fixtureHotelsDir } from './helpers.js';

const SLUG = 'resnexus-19175';
function bundle(): HotelBundle {
  const r = loadHotel(fixtureHotelsDir(), SLUG);
  if (!r.ok) throw new Error(r.errors.join('\n'));
  return r.bundle;
}
const topic = (b: HotelBundle, key: string) => {
  const s = findTopic(b, key);
  if (!s) throw new Error(`no topic ${key}`);
  return s;
};

describe('promptWithSources', () => {
  it('is the voice prompt, section by section, each with where it comes from', () => {
    const b = bundle();
    const sections = promptWithSources(b, 'voice');
    expect(sections.map((s) => s.body).join('\n\n')).toBe(buildSystemPrompt(b, 'voice'));
    const sources = sections.map((s) => s.source);
    expect(sources).toContain('_base/prompt/10-identity.md');
    expect(sources).toContain('topics/20-pets/prompt.md');
    expect(sources).toContain('generated from rules.escalation');
    expect(sources).toContain('generated from the KB and SOP titles');
    expect(sections.every((s) => s.body && !/\{\{\s*facts\./.test(s.body))).toBe(true);
  });

  it('prints a source line before each section', () => {
    const text = formatPromptWithSources(promptWithSources(bundle(), 'voice'));
    expect(text).toContain('──── from topics/20-pets/prompt.md ────\n# Pets');
    expect(text).toContain('──── generated from rules.escalation ────');
  });
});

describe('topic views', () => {
  it('finds a topic by id, folder or title', () => {
    const b = bundle();
    expect(topic(b, 'pets').file).toBe('topics/20-pets/sop.md');
    expect(topic(b, '20-pets').id).toBe('pets');
    expect(topic(b, 'pets ').id).toBe('pets'); // titles match loosely
    expect(findTopic(b, 'sauna')).toBeUndefined();
  });

  it('summarises every topic in order with its files, settings and facts', () => {
    const rows = topicSummaries(bundle());
    expect(rows.map((r) => r.folder)[0]).toBe('10-about');
    const pets = rows.find((r) => r.id === 'pets')!;
    expect(pets).toMatchObject({ folder: '20-pets', title: 'Pets', in_step: true, files: ['prompt.md', 'kb.md'], settings: ['pets'], not_live_yet: 0 });
    expect(pets.facts).toContain('pets.weight_limit_lbs');
    expect(formatTopicList(rows).split('\n')).toHaveLength(rows.length);
  });

  it('shows a topic rendered, with its links and what reaches Danny live vs after a phone sync', () => {
    const b = bundle();
    const v = topicView(b, topic(b, 'pets'));
    expect(v.text).not.toMatch(/\{\{/);
    expect(v.text).toContain(`${(b.facts.pets as { weight_limit_lbs: number }).weight_limit_lbs} pounds`);
    expect(v.linked_files).toContain("- Danny's instructions: [prompt.md](prompt.md)");
    expect(v.prompt_files.map((p) => p.file)).toEqual(['prompt.md']);
    expect(v.kb_files.map((k) => k.file)).toEqual(['kb.md']);
    expect(v.settings.map((s) => s.key)).toEqual(['pets']);
    expect(v.danny.live).toContain('Setting rules.pets');
    expect(v.danny.live).toContain('KB answer kb.md ("Pets")');
    expect(v.danny.live[0]).toMatch(/^SOP lookup: Danny reads "Pets"/);
    expect(v.danny.after_phone_sync).toContain('Prompt section prompt.md (voice, text)');
    expect(formatTopicView(v)).toContain('## Reaches phone calls after a phone sync');
  });

  it('lists the generated prompt sections a topic’s settings feed', () => {
    const b = bundle();
    const v = topicView(b, topic(b, 'handing-over'));
    expect(v.generated.map((g) => g.id)).toEqual(expect.arrayContaining(['escalation-rules', 'transfer']));
    expect(v.generated.find((g) => g.id === 'transfer')!.body).toMatch(/^# Putting a caller through/);
    expect(v.danny.after_phone_sync).toContain('Generated prompt section "transfer" (from rules.transfer)');
  });

  it('renders a changed fact everywhere the topic shows it', () => {
    const b = bundle();
    const changed = { ...b, facts: { ...b.facts, pets: { ...(b.facts.pets as object), weight_limit_lbs: 15 } } };
    expect(topicView(changed, topic(changed, 'pets')).text).toContain('15 pounds');
  });

  it('shows sentences waiting for code apart from the text, and an internal topic as not read by Danny', () => {
    const b = bundle();
    const s = { ...topic(b, 'pets'), danny_reads: false, notLiveYet: ['Pets get a welcome treat.'] };
    const v = topicView({ ...b, sop: { ...b.sop!, sections: b.sop!.sections.map((x) => (x.id === 'pets' ? s : x)) } }, s);
    expect(v.not_live_yet).toEqual(['Pets get a welcome treat.']);
    expect(v.text).not.toContain('welcome treat');
    expect(v.danny.live[0]).toBe('SOP lookup: none (internal topic)');
  });
});

describe('stack MCP topics', () => {
  it('read_hotel returns topics with their files; show_topic returns one topic in full', async () => {
    const prev = process.env.DEXTR_ROOT;
    process.env.DEXTR_ROOT = `${fixtureHotelsDir()}/..`;
    try {
      const run = (t: { execute?: unknown }, a: unknown) => (t.execute as (a: unknown, c: unknown) => Promise<Record<string, unknown>>)(a, {});
      const h = await run(stackTools.read_hotel, { hotel: SLUG });
      const pets = (h.topics as { id: string; prompt_sections: { file: string }[] }[]).find((t) => t.id === 'pets')!;
      expect(pets.prompt_sections.map((p) => p.file)).toEqual(['prompt.md']);
      expect((h.base as { prompt_sections: { file: string }[] }).prompt_sections[0].file).toMatch(/^_base\/prompt\//);
      const v = await run(stackTools.show_topic, { hotel: SLUG, topic: '20-pets' });
      expect(v.title).toBe('Pets');
      expect(await run(stackTools.show_topic, { hotel: SLUG, topic: 'sauna' })).toHaveProperty('error');
      expect(stackTools.show_topic.mcp?.annotations?.readOnlyHint).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.DEXTR_ROOT;
      else process.env.DEXTR_ROOT = prev;
    }
  });
});
