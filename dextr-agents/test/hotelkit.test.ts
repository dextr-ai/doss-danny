import { describe, expect, it } from 'vitest';
import { cpSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadHotel } from '../src/hotelkit/load.js';
import { lintBundle } from '../src/hotelkit/lint.js';
import { findLiterals } from '../src/hotelkit/values.js';
import { buildSystemPrompt, renderValues, sectionsFor } from '../src/hotelkit/prompt.js';
import { toolRegistry } from '../src/danny/tools.js';

import { copyFixtureHotels, fixtureHotelsDir } from './helpers.js';

const REPO = join(import.meta.dirname, '..');
const SLUG = 'resnexus-19175';

/** A throwaway copy of hotels/ + pms/ to mutate. */
function sandbox() {
  const root = mkdtempSync(join(tmpdir(), 'hotelkit-'));
  copyFixtureHotels(root);
  cpSync(join(REPO, 'pms'), join(root, 'pms'), { recursive: true });
  const file = (rel: string) => join(root, 'hotels', SLUG, rel);
  return {
    hotels: join(root, 'hotels'),
    write: (rel: string, text: string) => writeFileSync(file(rel), text),
    edit: (rel: string, from: string, to: string) => writeFileSync(file(rel), readFileSync(file(rel), 'utf8').replace(from, to)),
    done: () => rmSync(root, { recursive: true, force: true }),
  };
}
const load = (hotels: string) => {
  const r = loadHotel(hotels, SLUG);
  if (!r.ok) throw new Error(r.errors.join('\n'));
  return r.bundle;
};
const errorsOf = (hotels: string) => lintBundle(load(hotels), toolRegistry).filter((i) => i.level === 'error').map((i) => i.message);

describe('the real hotels', () => {
  it('load and lint with no errors', () => {
    for (const slug of ['resnexus-19175']) {
      const r = loadHotel(join(REPO, 'hotels'), slug);
      expect(r.ok, r.ok ? '' : r.errors.join('\n')).toBe(true);
      if (r.ok) expect(lintBundle(r.bundle, toolRegistry).filter((i) => i.level === 'error')).toEqual([]);
    }
  });

  it('compiles sections in order, base locked, values filled from facts and rules', () => {
    const b = load(fixtureHotelsDir());
    const ids = sectionsFor(b, 'voice').map((s) => s.id);
    expect(ids.slice(0, 3)).toEqual(['identity', 'caller-notes', 'honesty-and-scope']);
    expect(ids).toContain('property');
    expect(ids.at(-1)).toBe('kb-index');
    expect(b.sections.filter((s) => s.locked).every((s) => !s.editable)).toBe(true);
    const prompt = buildSystemPrompt(b, 'voice');
    expect(prompt).toContain('The lake covers 7 acres and the waterfall drops 50 feet');
    expect(prompt).not.toMatch(/\{\{\s*(facts|rules)\./);
    expect(renderValues('{{rules.cancellation.base.deadline_days}} days, ${{rules.cancellation.base.fee}}', b)).toBe('7 days, $35');
  });

  it('only includes sections for the channel', () => {
    const b = load(fixtureHotelsDir());
    expect(sectionsFor(b, 'text').map((s) => s.id)).not.toContain('phone-speaking'); // base voice-only
    expect(sectionsFor(b, 'text').map((s) => s.id)).toContain('property');
  });
});

describe('linter', () => {
  it('flags literals in editable text unless allowed', () => {
    expect(findLiterals('Costs $35 and 50% after 7 days; {{facts.x}} is fine.\n1. step one')).toEqual(['$35', '50%', '7']);
    const s = sandbox();
    s.edit('topics/10-about/prompt-property.md', '{{facts.property.waterfall_feet}} feet', '50 feet');
    expect(errorsOf(s.hotels).some((m) => m.includes('literal "50"'))).toBe(true);
    s.edit('topics/10-about/prompt-property.md', 'order: 60', 'order: 60\nallow_literals: [50]');
    expect(errorsOf(s.hotels).some((m) => m.includes('literal'))).toBe(false);
    s.done();
  });

  it('flags undeclared refs; a section that declares a switched-off tool drops out of that channel', () => {
    const s = sandbox();
    s.edit('topics/90-arrival-and-departure/prompt-checkin-checkout.md', 'clearly fits their plans.', 'clearly fits their plans. Or call ahead on {{facts.contact.public_phone}}, or call take_message.');
    const errs = errorsOf(s.hotels);
    expect(errs).toContain("uses facts.contact.public_phone but depends_on doesn't list it");
    expect(errs).toContain("uses tool.take_message but depends_on doesn't list it");
    s.write('tools.yaml', readFileSync(join(fixtureHotelsDir(), SLUG, 'tools.yaml'), 'utf8').replace('take_message: { channels: [voice, text] }', 'take_message: { channels: [voice] }'));
    s.edit('topics/90-arrival-and-departure/prompt-checkin-checkout.md', 'depends_on: [', 'depends_on: [facts.contact.public_phone, tool.take_message, ');
    // Declared: the section simply drops out of the text prompt, where take_message is off.
    expect(errorsOf(s.hotels).some((m) => m.startsWith('mentions take_message'))).toBe(false);
    expect(buildSystemPrompt(load(s.hotels), 'text')).not.toContain('# Check-in and check-out');
    expect(buildSystemPrompt(load(s.hotels), 'voice')).toContain('# Check-in and check-out');
    s.done();
  });

  it('flags unknown tools and tools that need a capability nobody provides', () => {
    const s = sandbox();
    s.write('tools.yaml', readFileSync(join(fixtureHotelsDir(), SLUG, 'tools.yaml'), 'utf8') + 'teleport_guest: { channels: [voice] }\n');
    expect(errorsOf(s.hotels).some((m) => m.startsWith('unknown tool "teleport_guest"'))).toBe(true);
    s.write('tools.yaml', readFileSync(join(fixtureHotelsDir(), SLUG, 'tools.yaml'), 'utf8'));
    const cap = join(s.hotels, '..', 'pms', 'resnexus', 'capabilities.yaml');
    writeFileSync(cap, readFileSync(cap, 'utf8').replace(/find_reservation:\s*\{ by: dextr_pms/, 'find_reservation: { by: none'));
    expect(errorsOf(s.hotels).some((m) => m.startsWith('find_reservation needs "find_reservation", which nobody provides yet'))).toBe(true);
    s.done();
  });

  it('rejects unknown values, bad frontmatter and hotel files that shadow base ids', () => {
    const s = sandbox();
    s.edit('topics/20-pets/kb.md', '{{facts.pets.weight_limit_lbs}}', '{{facts.pets.nope}}');
    s.write('topics/10-about/prompt-identity.md', '---\nid: identity\nused_by: [fax]\n---\nHi');
    const r = loadHotel(s.hotels, SLUG);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.join('\n')).toMatch(/used_by/);
    }
    s.write('topics/10-about/prompt-identity.md', '---\nid: identity\n---\nHi');
    const r2 = loadHotel(s.hotels, SLUG);
    expect(!r2.ok && r2.errors.some((e) => e.includes('duplicate section id "identity"'))).toBe(true);
    s.done();
  });

  it('reads prompt and KB files from topic folders: the id comes from the file name, and old flat folders are refused', () => {
    const s = sandbox();
    const b = load(s.hotels);
    // prompt.md / kb.md carry the topic's own id; prompt-<id>.md / kb-<id>.md the named one. Paths are relative to the hotel.
    expect(b.sections.find((x) => x.id === 'pets')?.file).toBe('topics/20-pets/prompt.md');
    expect(b.kb.find((x) => x.id === 'wifi')?.file).toBe('topics/75-amenities/kb-wifi.md');
    expect(b.sections.find((x) => x.id === 'identity')?.file).toBe('_base/prompt/10-identity.md');
    // Hotel KB topics keep their `order` (Danny's KB index), before the shared base ones.
    expect(b.kb.slice(0, 3).map((k) => k.id)).toEqual(['cancellation-policy', 'payments-deposits', 'pets']);
    expect(b.kb.at(-1)?.locked).toBe(true);

    s.write('topics/20-pets/kb-rv.md', '---\nid: rv-pets\ntitle: RV pets\n---\nHi');
    s.write('topics/20-pets/notes.md', 'scratch');
    const bad = loadHotel(s.hotels, SLUG);
    expect(!bad.ok && bad.errors).toEqual(
      expect.arrayContaining([
        'topics/20-pets/kb-rv.md: id "rv-pets" must match the file name (kb-rv-pets.md)',
        'topics/20-pets/notes.md: a topic folder holds sop.md, prompt.md / prompt-<id>.md and kb.md / kb-<id>.md only',
      ]),
    );
    rmSync(join(s.hotels, SLUG, 'topics/20-pets/kb-rv.md'));
    rmSync(join(s.hotels, SLUG, 'topics/20-pets/notes.md'));
    mkdirSync(join(s.hotels, SLUG, 'kb'));
    const old = loadHotel(s.hotels, SLUG);
    expect(!old.ok && old.errors.some((e) => e.startsWith('kb/: hotel prompt sections, KB topics and SOP topics now live in topics/'))).toBe(true);
    s.done();
  });
});

describe('review fixes', () => {
  it('requires tools.yaml', () => {
    const s = sandbox();
    rmSync(join(s.hotels, SLUG, 'tools.yaml'));
    const r = loadHotel(s.hotels, SLUG);
    expect(!r.ok && r.errors.some((e) => e.startsWith('tools.yaml is missing'))).toBe(true);
    s.done();
  });

  it('generated sections only mention tools that are on, and the linter checks them', () => {
    const s = sandbox();
    s.write('tools.yaml', readFileSync(join(fixtureHotelsDir(), SLUG, 'tools.yaml'), 'utf8').replace('take_message: { channels: [voice, text] }', 'take_message: { channels: [text] }').replace('search_knowledge_base: { channels: [voice, text] }', 'search_knowledge_base: { channels: [text] }'));
    const b = load(s.hotels);
    const voice = buildSystemPrompt(b, 'voice');
    expect(voice).not.toContain('# Knowledge base topics');
    expect(voice).toContain('contact the hotel directly');
    expect(buildSystemPrompt(b, 'text')).toContain('# Knowledge base topics');
    // The locked base "your job" section depends on take_message, so it drops out of the voice prompt.
    expect(voice).not.toContain('# Your job');
    expect(errorsOf(s.hotels).some((m) => m === 'mentions take_message, which tools.yaml has off for voice')).toBe(false);
    s.done();
  });

  it('checks {{refs}} and literals inside rules.yaml text', () => {
    const s = sandbox();
    s.edit('rules.yaml', '{{rules.cancellation.base.fee}}', '{{rules.cancellation.base.fees}}');
    const r = loadHotel(s.hotels, SLUG);
    expect(!r.ok && r.errors.some((e) => e.includes('cancellation.base.text') && e.includes('rules.cancellation.base.fees'))).toBe(true);
    s.edit('rules.yaml', '{{rules.cancellation.base.fees}}', '35');
    expect(errorsOf(s.hotels).some((m) => m.includes('literal "$35"'))).toBe(true);
    s.done();
  });

  it('allow_literals accepts times and phone numbers as written', () => {
    const s = sandbox();
    s.edit('topics/90-arrival-and-departure/prompt-checkin-checkout.md', 'clearly fits their plans.', 'clearly fits their plans. Guests should call ahead on 385-218-2637 before 2:00 PM.');
    expect(errorsOf(s.hotels).filter((m) => m.includes('literal')).length).toBeGreaterThan(0);
    s.edit('topics/90-arrival-and-departure/prompt-checkin-checkout.md', 'order: 62', "order: 62\nallow_literals: ['385-218-2637', '2:00 PM']");
    expect(errorsOf(s.hotels).filter((m) => m.includes('literal'))).toEqual([]);
    s.done();
  });

  it('speaks a room override’s own cancellation numbers', async () => {
    const { cancellationTerms } = await import('../src/danny/tools.js');
    const s = sandbox();
    s.edit('rules.yaml', 'cancellation:\n  base:', 'cancellation:\n  overrides:\n    - { unit_groups: [11547], deadline_days: 14, fee: 0 }\n  base:');
    // Refund tiers apply to every room and are what cancelling enforces, so they're quoted when set.
    const withTiers = load(s.hotels);
    expect(cancellationTerms(withTiers, '11547')?.text).toMatch(/30\+ days before arrival: full refund/);
    // Without tiers, each room's own deadline and fee.
    const b = { ...withTiers, rules: { ...withTiers.rules, cancellation: { ...withTiers.rules.cancellation!, tiers: undefined } } };
    expect(cancellationTerms(b, '11547')).toMatchObject({ deadline_days: 14, fee: 0 });
    expect(cancellationTerms(b, '11547')?.text).toContain('Cancel at least 14 days');
    expect(cancellationTerms(b, '11549')?.text).toContain('Cancel at least 7 days');
    s.done();
  });
});
