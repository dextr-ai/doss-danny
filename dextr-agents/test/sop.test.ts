import { describe, expect, it } from 'vitest';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadHotel } from '../src/hotelkit/load.js';
import { checkSection, checkSop, dannySop, formatSopFile, linkedFiles, parseSopFile, renderSop, restampText, withLinkedFiles } from '../src/hotelkit/sop.js';
import { buildSystemPrompt, findKbSections } from '../src/hotelkit/prompt.js';
import { lintBundle } from '../src/hotelkit/lint.js';
import { toolRegistry } from '../src/danny/tools.js';
import { copyFixtureHotels, fixtureHotelsDir } from './helpers.js';

const REPO = join(import.meta.dirname, '..');
const SLUG = 'resnexus-19175';

type Copy = { dir: string; hotels: string; root: string; edit: (file: string, from: string, to: string) => void; put: (folder: string, body: string, opts?: PutOpts) => void };
type PutOpts = { title?: string; notLiveYet?: string[]; allow?: string[]; dannyReads?: boolean };

/** A throwaway copy of the fixture hotel. `put` writes a topic's sop.md the way DOSS does: formatted, linked, stamped. */
function withCopy(f: (h: Copy) => void | Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'sop-'));
  copyFixtureHotels(root);
  cpSync(join(REPO, 'pms'), join(root, 'pms'), { recursive: true });
  const hotels = join(root, 'hotels');
  const dir = join(hotels, SLUG);
  const edit = (file: string, from: string, to: string) => {
    const t = readFileSync(join(dir, file), 'utf8');
    if (!t.includes(from)) throw new Error(`not in ${file}: ${from}`);
    writeFileSync(join(dir, file), t.replace(from, to));
  };
  const put = (folder: string, body: string, o: PutOpts = {}) => {
    const path = join(dir, 'topics', folder, 'sop.md');
    mkdirSync(join(dir, 'topics', folder), { recursive: true });
    const prev = existsSync(path) ? parseSopFile(folder, readFileSync(path, 'utf8')).section : undefined;
    const meta = { title: o.title ?? prev?.title ?? folder, danny_reads: o.dannyReads ?? true, sample: false, allow_literals: o.allow ?? [] };
    writeFileSync(path, formatSopFile(meta, body, o.notLiveYet ?? [], ['- None']));
    const topic = (b: ReturnType<typeof bundle>) => b.sop!.sections.find((s) => s.file === `topics/${folder}/sop.md`)!;
    const b = bundle(hotels);
    writeFileSync(path, withLinkedFiles(readFileSync(path, 'utf8'), linkedFiles(b, topic(b))));
    writeFileSync(path, restampText(readFileSync(path, 'utf8'), topic(bundle(hotels)).stamp));
  };
  return Promise.resolve(f({ dir, hotels, root, edit, put })).finally(() => rmSync(root, { recursive: true, force: true }));
}
const bundle = (hotels: string) => {
  const r = loadHotel(hotels, SLUG);
  if (!r.ok) throw new Error(r.errors.join('\n'));
  return r.bundle;
};
const errors = (hotels: string) => lintBundle(bundle(hotels), toolRegistry).filter((i) => i.level === 'error').map((i) => `${i.file}: ${i.message}`);
const OUT_OF_STEP = /changed since DOSS last confirmed/;
const PETS = 'We welcome pets under {{facts.pets.weight_limit_lbs}} pounds in some rooms:\n\n{{explain.pets}}\n\nThey use {{facts.pets.relief_area}}.';

describe('SOP topics: the file', () => {
  it('reads frontmatter, the owner’s text, "Not live yet" and "Linked files"; BOMs, CRLF and private notes are handled', () => {
    const text = '﻿---\r\ntitle: Pets\r\nsynced: 0123456789ab\r\n---\r\nNo pets. <!-- owner: maybe next year -->\r\n\r\n## Not live yet\r\n\r\n- Pets get a treat for $5,\r\n  on arrival.\r\n\r\n## Linked files\r\n\r\n- None\r\n';
    const { section } = parseSopFile('20-pets', text);
    expect(section).toEqual(expect.objectContaining({ id: 'pets', order: 20, title: 'Pets', file: 'topics/20-pets/sop.md', body: 'No pets.', notLiveYet: ['Pets get a treat for $5, on arrival.'], linked: '- None', danny_reads: true, synced: '0123456789ab' }));
    expect(parseSopFile('20-pets', '---\ntitle: Pets\n---\nNo pets.').section?.linked).toBeNull();
  });

  it('reads "## Not live yet" and "## Linked files" in any case, so a sentence waiting for code never reaches Danny', () => {
    const { section } = parseSopFile('75-amenities', '---\ntitle: Amenities\n---\nA hot tub.\n\n## Not Live  Yet\n\n- We will open a spa soon.\n\n## linked files\n\n- None\n');
    expect(section).toEqual(expect.objectContaining({ body: 'A hot tub.', notLiveYet: ['We will open a spa soon.'], linked: '- None' }));
  });

  it('reads other forms of the "Not live yet" and "Linked files" headings the same way, and refuses ones that aren\u2019t headings', () => {
    const read = (nly: string, linked = '## Linked files') => parseSopFile('75-amenities', `---\ntitle: Amenities\n---\nA hot tub.\n\n${nly}\n\n- We will open a spa soon.\n\n${linked}\n\n- None\n`);
    for (const h of ['## Not live yet:', '### Not live yet', '#  NOT-LIVE-YET.', '# Not live yet']) {
      expect(read(h).section, h).toEqual(expect.objectContaining({ body: 'A hot tub.', notLiveYet: ['We will open a spa soon.'], linked: '- None' }));
    }
    expect(read('## Not live yet', '### Linked files:').section?.linked).toBe('- None');
    // Not a heading: it would be read as the owner's text, so Danny would read the sentence as live policy.
    for (const line of ['**Not live yet**', 'Not live yet:', '#Not live yet']) expect(read(line).problem, line).toContain('write it as "## Not live yet"');
    expect(read('## Not live yet', 'Linked files:').problem).toContain('write it as "## Linked files"');
    // A "# Title" line left in the text: the title is in the frontmatter.
    expect(parseSopFile('20-pets', '---\ntitle: Pets\n---\n# Pets\n\nNo pets.\n').problem).toContain('the title goes in the frontmatter');
    expect(parseSopFile('20-pets', '---\ntitle: Pets\n---\nNo pets.\n\n### Sub heading\n\nStill none.\n').section?.body).toContain('### Sub heading');
    // Rewriting the links replaces a variant heading instead of adding a second one.
    const relinked = withLinkedFiles('---\ntitle: Pets\n---\nNo pets.\n\n### Linked files:\n\n- old\n', ['- None']);
    expect(relinked).toBe('---\ntitle: Pets\n---\nNo pets.\n\n## Linked files\n\n- None\n');
  });

  it('refuses the old format, bad names, bad frontmatter, and anything after "Linked files"', () => {
    expect(parseSopFile('30-idea', '# New idea\n<!-- dextr: {codified_in: [rules.pets]} -->\nWe should do X.\n').problem).toContain('old "# Title" format');
    expect(parseSopFile('pets', '---\ntitle: Pets\n---\n').problem).toContain('named NN-<topic>');
    expect(parseSopFile('20-pets', '---\ntitle: Pets\ncodified_in: [rules.pets]\n---\n').problem).toContain('frontmatter');
    expect(parseSopFile('20-pets', '---\ntitle: Pets\n---\nHi.\n\n## Linked files\n\n- None\n\n## More\n').problem).toContain('must come before');
  });

  it('writes the same structure DOSS writes: frontmatter, text, "Not live yet" only when there is some, "Linked files" last', () => {
    const meta = { title: 'Pets', danny_reads: false, sample: false, allow_literals: ['24/7'] };
    expect(formatSopFile(meta, 'Text.', [], ['- None'])).toBe('---\ntitle: Pets\ndanny_reads: false\nallow_literals: [24/7]\n---\nText.\n\n## Linked files\n\n- None\n');
    expect(formatSopFile({ ...meta, danny_reads: true, allow_literals: [] }, 'Text.', ['Soon $5.'], ['- None'])).toBe('---\ntitle: Pets\n---\nText.\n\n## Not live yet\n\n- Soon $5.\n\n## Linked files\n\n- None\n');
    expect(restampText('---\ntitle: Pets\n---\nText.\n', 'abcdefabcdef')).toBe('---\ntitle: Pets\nsynced: abcdefabcdef\n---\nText.\n');
  });
});

describe('SOP topics: one source for every value', () => {
  it('the fixture loads with only the content errors left (typed values, settings not shown yet)', () => {
    const b = bundle(fixtureHotelsDir());
    expect(checkSop(b).filter((i) => i.level === 'error')).toEqual([]);
    expect(renderSop(b)).not.toContain('changed since');
  });

  it('{{explain.pets}} shows the pets setting in the explainer’s words in SOP text; in a KB file it’s an error', () =>
    withCopy(({ hotels, put, edit }) => {
      put('20-pets', PETS);
      const b = bundle(hotels);
      expect(renderSop(b)).toContain('- Suite and Standard King Room: up to 2 pets, $50 per pet per night.');
      expect(dannySop(b).find((s) => s.title === 'Pets')?.body).toContain('We welcome pets under 10 pounds in some rooms:\n\n- Suite and Standard King Room: up to 2 pets');
      expect(errors(hotels)).toEqual([]);
      expect(errors(hotels).some((e) => e.includes('sets pets, but no SOP topic shows it'))).toBe(false);

      edit('topics/20-pets/kb.md', '- Pets can\'t', '{{explain.pets}}\n- Pets can\'t');
      expect(errors(hotels)).toContain('topics/20-pets/kb.md: {{explain.<setting>}} only works in SOP text (sop.md): use {{facts.x}} or {{rules.x}} here');
    }));

  it('unknown or unset settings and missing values in SOP text are errors, and Danny doesn’t read the topic', () =>
    withCopy(({ hotels, put }) => {
      put('20-pets', `${PETS}\n\n{{explain.parking}} {{facts.pets.nope}}`);
      const e = errors(hotels);
      expect(e.some((x) => x.startsWith('topics/20-pets/sop.md: {{explain.parking}}: there\'s no setting "parking"'))).toBe(true);
      expect(e).toContain('topics/20-pets/sop.md: unknown value {{facts.pets.nope}}');
      expect(dannySop(bundle(hotels)).some((s) => s.title === 'Pets')).toBe(false);
    }));

  it('a misspelt placeholder is an error, never shown raw to Danny, and hides no typed value', () =>
    withCopy(({ hotels, put }) => {
      for (const p of ['{{explain.pets.rooms}}', '{{fact.pets.weight_limit_lbs}}', '{{Facts.pets.relief_area}}', '{{$50 per pet}}', '{{facts.pets.relief_area}']) {
        put('20-pets', `${PETS}\n\nAlso ${p}.`);
        expect(errors(hotels).some((e) => e.startsWith('topics/20-pets/sop.md: unknown placeholder'))).toBe(true);
        expect(dannySop(bundle(hotels)).some((s) => s.title === 'Pets')).toBe(false);
      }
    }));

  it('a setting can’t be shown under "Not live yet": it’s live', () =>
    withCopy(({ hotels, put }) => {
      put('20-pets', 'We welcome some pets.', { notLiveYet: ['{{explain.pets}}'] });
      const e = errors(hotels);
      expect(e).toContain('topics/20-pets/sop.md: {{explain.pets}} is under "Not live yet": a setting is live, so show it in the text above');
      expect(e).toContain('topics/: rules.yaml sets pets, but no SOP topic shows it: add {{explain.pets}} to the topic it belongs to');
    }));

  it('a misspelt placeholder in a prompt section or KB topic is an error', () =>
    withCopy(({ hotels, edit }) => {
      edit('topics/20-pets/prompt.md', '# Pets', '# Pets\n\nLimit {{fact.pets.weight_limit_lbs}} pounds.');
      expect(errors(hotels)).toContain('topics/20-pets/prompt.md: unknown placeholder "{{fact.pets.weight_limit_lbs}}": use {{facts.x}} or {{rules.x}}');
    }));

  it('text inside rules.yaml takes only {{facts.x}} / {{rules.x}}', () =>
    withCopy(({ hotels, edit }) => {
      edit('rules.yaml', 'when: "Wedding blocks or event room blocks"', 'when: "Questions about {{explain.pets}} or {{fact.x}}"');
      const e = errors(hotels);
      expect(e).toContain('rules.yaml escalation.situations.0.when: {{explain.<setting>}} only works in SOP text (sop.md): use {{facts.x}} or {{rules.x}} here');
      expect(e).toContain('rules.yaml escalation.situations.0.when: unknown placeholder "{{fact.x}}": use {{facts.x}} or {{rules.x}}');
    }));

  it('a typed "$60" in SOP text is an error, but fine under "Not live yet" or in allow_literals', () =>
    withCopy(({ hotels, put }) => {
      put('20-pets', `${PETS}\n\nA deep clean costs $60.`);
      expect(errors(hotels)).toContain('topics/20-pets/sop.md: typed value "$60" in the SOP text: use {{facts.x}} or {{explain.<setting>}}, or move the sentence under "## Not live yet"');
      put('20-pets', PETS, { notLiveYet: ['A deep clean costs $60.'] });
      expect(errors(hotels).filter((e) => e.startsWith('topics/20-pets/'))).toEqual([]);
      put('20-pets', `${PETS}\n\nA deep clean costs $60.`, { allow: ['$60'] });
      expect(errors(hotels).filter((e) => e.startsWith('topics/20-pets/'))).toEqual([]);
    }));

  it('each configured setting is shown by exactly one topic', () =>
    withCopy(({ hotels, put }) => {
      put('20-pets', 'We welcome some pets.');
      expect(errors(hotels)).toContain('topics/: rules.yaml sets pets, but no SOP topic shows it: add {{explain.pets}} to the topic it belongs to');
      put('20-pets', PETS);
      put('15-rooms', 'Rooms.\n\n{{explain.pets}}');
      expect(errors(hotels)).toContain('topics/: pets is shown by 2 topics (topics/15-rooms/sop.md, topics/20-pets/sop.md): show each setting with {{explain.pets}} in exactly one');
    }));

  it('changing a fact changes the SOP, prompt and KB text, and no topic’s stamp', () =>
    withCopy(({ hotels, put, edit }) => {
      put('20-pets', PETS);
      const stamps = (b: ReturnType<typeof bundle>) => b.sop!.sections.map((s) => `${s.id}:${s.stamp}:${s.synced}`);
      const before = bundle(hotels);
      edit('facts.yaml', 'weight_limit_lbs: 10', 'weight_limit_lbs: 15');
      const after = bundle(hotels);
      expect(stamps(after)).toEqual(stamps(before));
      expect(renderSop(after)).toContain('We welcome pets under 15 pounds');
      expect(buildSystemPrompt(after, 'voice')).toContain('Pets under 15 pounds are welcome');
      expect(findKbSections(after, ['Pets']).map((f) => f.body).join('\n')).toContain('under 15 pounds');
      expect(findKbSections(after, ['Pets']).find((f) => f.source === 'sop')?.body).toContain('We welcome pets under 15 pounds');
      // A setting change is shown too, still in step.
      edit('rules.yaml', 'max_per_room: 2', 'max_per_room: 1');
      expect(renderSop(bundle(hotels))).toContain('up to 1 pet, $50 per pet per night');
      expect(stamps(bundle(hotels))).toEqual(stamps(before));
      expect(errors(hotels)).toEqual([]);
    }));

  it('Danny never sees "Not live yet" or "Linked files"; owners see what’s waiting for approval', () =>
    withCopy(({ hotels, put }) => {
      put('20-pets', PETS, { notLiveYet: ['Pets get a welcome treat for $5.'] });
      const b = bundle(hotels);
      const sop = findKbSections(b, ['Pets']).find((f) => f.source === 'sop')!.body;
      expect(sop).toContain('We welcome pets under 10 pounds');
      for (const hidden of ['welcome treat', 'Not live yet', 'Linked files', 'kb.md']) expect(sop).not.toContain(hidden);
      expect(JSON.stringify(dannySop(b))).not.toContain('welcome treat');
      const owners = renderSop(b);
      expect(owners).toContain('> **Waiting for someone from the team to approve it**\n> - Pets get a welcome treat for $5.');
      expect(owners).not.toContain('Linked files');
    }));
});

describe('SOP topics: linked files and stamps', () => {
  it('"Linked files" lists the folder’s files, the settings and values used, and the generated sections fed', () =>
    withCopy(({ hotels, put, dir }) => {
      put('30-deposits', 'Deposits.\n\n{{explain.deposit}}\n\n{{explain.payments}}\n\nCards: {{facts.payments.cards}}. Link: {{rules.payments.link_expires_minutes}} minutes.');
      const text = readFileSync(join(dir, 'topics/30-deposits/sop.md'), 'utf8');
      // A generated section is linked only when it exists: the fixture has no payments setting, so there's no "payments" section.
      expect(text).toContain(
        "## Linked files\n\n- Danny's answer: [kb-payments-deposits.md](kb-payments-deposits.md)\n- Settings: [rules.yaml → deposit, payments](../../rules.yaml)\n- Values: [facts.yaml → payments.cards](../../facts.yaml)\n",
      );
      expect(text).not.toContain('Generated for Danny');
      put('70-handing-over', 'Handing over.\n\n{{explain.escalation}}\n\n{{explain.transfer}}');
      expect(readFileSync(join(dir, 'topics/70-handing-over/sop.md'), 'utf8')).toContain(
        '- Generated for Danny: "escalation-rules" prompt section (from rules.escalation)\n- Generated for Danny: "transfer" prompt section (from rules.transfer)',
      );
      put('95-team-jobs', 'Nothing linked here.', { title: 'Team jobs' });
      expect(readFileSync(join(dir, 'topics/95-team-jobs/sop.md'), 'utf8')).toMatch(/## Linked files\n\n- None\n$/);
    }));

  it('changing rules.yaml or tools.yaml never changes a stamp, but a generated section that goes away makes "Linked files" stale', () =>
    withCopy(({ hotels, edit }) => {
      edit('rules.yaml', 'transfer:\n  enabled: true', 'transfer:\n  enabled: false');
      edit('tools.yaml', 'transfer_to_manager: { channels: [voice] }', 'transfer_to_manager: { channels: [] }');
      // The "transfer" prompt section is gone, so the link to it is stale; the topic is still in step, and Danny still reads it.
      expect(errors(hotels).filter((e) => e.startsWith('topics/70-handing-over'))).toEqual([
        'topics/70-handing-over/sop.md: "## Linked files" doesn\'t match the topic\'s files, settings and values (or which prompt sections tools.yaml and rules.yaml generate): DOSS rewrites it on every update_hotel, or run pnpm sop:confirm resnexus-19175 70-handing-over',
      ]);
      const b = bundle(hotels);
      expect(linkedFiles(b, b.sop!.sections.find((s) => s.id === 'handing-over')!)).not.toContain('- Generated for Danny: "transfer" prompt section (from rules.transfer)');
      expect(dannySop(b).some((s) => s.title === 'When Danny hands over to the team')).toBe(true);
    }));

  it('a stamp survives a sop.md saved with a BOM and CRLF line ends', () =>
    withCopy(({ hotels, dir }) => {
      const path = join(dir, 'topics/20-pets/sop.md');
      writeFileSync(path, `\uFEFF${readFileSync(path, 'utf8').replace(/^synced:.*\n/m, 'synced: aaaaaaaaaaaa\n').replace(/\n/g, '\r\n')}`);
      const s = () => bundle(hotels).sop!.sections.find((x) => x.id === 'pets')!;
      expect(s().synced).not.toBe(s().stamp);
      writeFileSync(path, restampText(readFileSync(path, 'utf8'), s().stamp));
      expect(s().synced).toBe(s().stamp);
    }));

  it('a missing or stale "Linked files" is an error', () =>
    withCopy(({ hotels, put, dir, edit }) => {
      put('20-pets', PETS);
      writeFileSync(join(dir, 'topics/20-pets/kb-pet-treats.md'), '---\nid: pet-treats\ntitle: Pet treats\n---\n- Ask at the front desk.\n');
      expect(errors(hotels)).toContain('topics/20-pets/sop.md: "## Linked files" doesn\'t match the topic\'s files, settings and values (or which prompt sections tools.yaml and rules.yaml generate): DOSS rewrites it on every update_hotel, or run pnpm sop:confirm resnexus-19175 20-pets');
      edit('topics/20-pets/sop.md', readFileSync(join(dir, 'topics/20-pets/sop.md'), 'utf8').slice(readFileSync(join(dir, 'topics/20-pets/sop.md'), 'utf8').indexOf('## Linked files')), '');
      expect(errors(hotels).some((e) => e.startsWith('topics/20-pets/sop.md: no "## Linked files" section'))).toBe(true);
    }));

  it('any change to a topic’s files made outside DOSS puts it out of step, and Danny stops reading it', () =>
    withCopy(({ hotels, put, edit }) => {
      put('20-pets', PETS);
      expect(dannySop(bundle(hotels)).some((s) => s.title === 'Pets')).toBe(true);
      edit('topics/20-pets/kb.md', 'Pets stay on a leash', 'Pets stay on a short leash');
      expect(errors(hotels).some((e) => e.startsWith('topics/20-pets/sop.md') && OUT_OF_STEP.test(e))).toBe(true);
      expect(dannySop(bundle(hotels)).some((s) => s.title === 'Pets')).toBe(false);
      expect(buildSystemPrompt(bundle(hotels), 'voice').split("The hotel's own policies (SOP)")[1]).not.toMatch(/\n- Pets\n/);
    }));

  it('every prompt section and KB topic sits in a topic folder with its sop.md', () =>
    withCopy(({ hotels, dir }) => {
      rmSync(join(dir, 'topics/80-extras/sop.md'));
      const e = errors(hotels);
      expect(e).toContain("topics/: topics/80-extras has no sop.md: every topic starts from the owner's text");
      expect(e).toContain('topics/80-extras/prompt.md: prompt section "extras" isn\'t in an SOP topic\'s folder');
    }));

  it('titles carry no values and are unique', () =>
    withCopy(({ hotels, put }) => {
      put('90-arrival-and-departure', 'Arrivals.', { title: 'Arrival and departure, late check-out until 3 PM' });
      put('25-pets-rv', 'RV pets are welcome.', { title: 'Pets' });
      const e = errors(hotels);
      expect(e.some((x) => x.startsWith('topics/90-arrival-and-departure/sop.md: the title') && x.includes('has values'))).toBe(true);
      expect(e).toContain('topics/25-pets-rv/sop.md: same title as topics/20-pets/sop.md: Danny looks topics up by title, so each needs its own');
    }));

  it('a title is plain text: a placeholder in it is an error, and Danny doesn\u2019t read the topic', () =>
    withCopy(({ hotels, put }) => {
      put('20-pets', PETS, { title: 'Pets {{facts.pets.weight_limit_lbs}}' });
      put('75-amenities', 'A hot tub.', { title: 'Amenities {{explain.pets}}' });
      const e = errors(hotels);
      expect(e).toContain('topics/20-pets/sop.md: the title "Pets {{facts.pets.weight_limit_lbs}}" has a placeholder: titles are plain text, so keep values and settings in the text');
      expect(e.some((x) => x.startsWith('topics/75-amenities/sop.md: the title "Amenities {{explain.pets}}" has a placeholder'))).toBe(true);
      const titles = dannySop(bundle(hotels)).map((s) => s.title);
      expect(titles.some((t) => t.includes('{{'))).toBe(false);
    }));

  it('flags a dated setting only once it has ended, not a running sale whose first step is over', async () => {
    const { RulesSchema } = await import('../src/hotelkit/configs/index.js');
    const b = bundle(fixtureHotelsDir());
    const s = { ...b.sop!.sections[0], body: '{{explain.promotions}}' };
    const promo = (from: string, to: string, until: string) => ({ ...b, hotel: { ...b.hotel, timezone: 'UTC' }, rules: RulesSchema.parse({ promotions: [{ id: 'p', name: 'Sale', from, to, description: 'x', tiers: [{ until, percent: 10 }] }] }) });
    const ago = (d: number) => new Date(Date.now() - d * 86400_000).toISOString().slice(0, 10);
    const ahead = (d: number) => new Date(Date.now() + d * 86400_000).toISOString().slice(0, 10);
    const warns = (x: ReturnType<typeof promo>) => checkSection(x, s).filter((i) => i.message.includes('have passed'));
    expect(warns(promo(ago(20), ahead(10), ago(5)))).toEqual([]); // still running
    expect(warns(promo(ago(40), ago(10), ago(20)))).toHaveLength(1); // over
  });

  it('never shows Danny the owner’s private notes in a KB topic', () =>
    withCopy(({ hotels, edit }) => {
      edit('topics/75-amenities/kb-wifi.md', '- **Network:**', '<!-- router reset code 0000 -->\n- **Network:**');
      const wifi = findKbSections(bundle(hotels), ['WiFi']).find((f) => f.source === 'kb');
      expect(wifi?.body).toContain('Lakeside-Guest');
      expect(wifi?.body).not.toContain('router reset');
    }));

  it('Danny can look up in-step topics, but not internal ones', () =>
    withCopy(({ hotels, put }) => {
      put('70-handing-over', 'Some requests need one of us.', { dannyReads: false });
      const b = bundle(hotels);
      const found = findKbSections(b, ['Pets', 'When Danny hands over to the team']);
      expect(found.map((f) => `${f.source}:${f.title}`)).toEqual(expect.arrayContaining(['sop:Pets']));
      expect(found.some((f) => f.title === 'When Danny hands over to the team')).toBe(false);
      const prompt = buildSystemPrompt(b, 'voice');
      expect(prompt).toContain("The hotel's own policies (SOP)");
      expect(prompt).toContain('- Extras for sale');
      expect(prompt).not.toContain('- When Danny hands over to the team');
      expect(renderSop(b)).toContain("> Internal: Danny doesn't read this topic.");
    }));

  it('a broken or missing SOP never stops Danny loading the hotel; the linter reports it', () =>
    withCopy(({ hotels, dir }) => {
      writeFileSync(join(dir, 'topics', '20-pets', 'sop.md'), '---\ntitle: [nope\n---\nhi');
      expect(errors(hotels).some((e) => e.includes('frontmatter'))).toBe(true);
      rmSync(join(dir, 'topics', '20-pets', 'sop.md'));
      expect(errors(hotels)).toContain("topics/: topics/20-pets has no sop.md: every topic starts from the owner's text");
      rmSync(join(dir, 'topics'), { recursive: true });
      expect(bundle(hotels).sop).toBeNull();
      expect(errors(hotels).some((e) => e.includes('topics/ is missing'))).toBe(true);
    }));
});

describe('DOSS and the SOP (update_hotel with typed edits)', () => {
  async function doss(root: string) {
    mkdirSync(join(root, 'src'), { recursive: true });
    process.env.DEXTR_ROOT = root;
    const { jsonEditor } = await import('./helpers.js');
    const { dossTools, hotelWriteTools, setHotelEditor } = await import('../src/doss/tools.js');
    setHotelEditor(jsonEditor);
    const tools = { ...dossTools, ...hotelWriteTools };
    return (t: 'update_hotel' | 'undo_change', a: object) => (tools[t].execute as (a: object, c: never) => Promise<Record<string, unknown>>)(a, {} as never);
  }
  const cleanup = async () => {
    delete process.env.DEXTR_ROOT;
    (await import('../src/doss/tools.js')).setHotelEditor(null);
  };
  const topic = (title: string, body: string, not_live_yet: string[] = []) => JSON.stringify({ title, body, not_live_yet, danny_reads: true });
  const sop = (target: string, title: string, body: string, nly: string[] = []) => ({ kind: 'sop', target, instruction: topic(title, body, nly) });
  const run1 = (run: Awaited<ReturnType<typeof doss>>, edits: object[], confirm: string[] = []) => run('update_hotel', { hotel: SLUG, summary: 't', edits, confirm });
  const BOOKING = '{{explain.min_stay}}\n\n{{explain.booking_window}}\n\n{{explain.same_day_booking}}\n\n{{explain.alternative_dates}}';
  const sameDay = (time: string) => JSON.stringify({ allowed: true, cutoff_time: time, after_cutoff: 'take_message' });

  it('an sop edit writes the new format: frontmatter, the text, "Not live yet" only when given, generated "Linked files", stamped', () =>
    withCopy(async ({ root, dir, hotels, edit }) => {
      try {
        const run = await doss(root);
        edit('topics/20-pets/sop.md', 'title: Pets\n', 'title: Pets\nallow_literals: [24/7]\n');
        edit('topics/20-pets/sop.md', 'Pets stay on a leash', '<!-- vet: Dr. Lee -->\nPets stay on a leash');
        const out = await run1(run, [sop('pets', 'Pets', PETS)]);
        expect(out, JSON.stringify(out).slice(0, 600)).toMatchObject({ applied: true });
        const file = readFileSync(join(dir, 'topics/20-pets/sop.md'), 'utf8');
        expect(file).toMatch(/^---\ntitle: Pets\nallow_literals: \[24\/7\]\nsynced: [0-9a-f]{12}\n---\nWe welcome pets under \{\{facts\.pets\.weight_limit_lbs\}\} pounds/);
        expect(file).toContain('<!-- vet: Dr. Lee -->');
        expect(file).not.toContain('Not live yet');
        expect(file).toMatch(
          /## Linked files\n\n- Danny's instructions: \[prompt\.md\]\(prompt\.md\)\n- Danny's answer: \[kb\.md\]\(kb\.md\)\n- Settings: \[rules\.yaml → pets\]\(\.\.\/\.\.\/rules\.yaml\)\n- Values: \[facts\.yaml → pets\.weight_limit_lbs, pets\.relief_area\]\(\.\.\/\.\.\/facts\.yaml\)\n$/,
        );
        expect(errors(hotels)).toEqual([]);

        expect(await run1(run, [sop('pets', 'Pets', PETS, ['Pets get a welcome treat for $5.'])])).toMatchObject({ applied: true });
        expect(readFileSync(join(dir, 'topics/20-pets/sop.md'), 'utf8')).toContain('\n\n## Not live yet\n\n- Pets get a welcome treat for $5.\n\n## Linked files\n');
        // A typed value in the text is refused, and nothing changes.
        const before = readFileSync(join(dir, 'topics/20-pets/sop.md'), 'utf8');
        const refused = await run1(run, [sop('pets', 'Pets', `${PETS}\n\nA deep clean costs $60.`)]);
        expect(refused).toMatchObject({ applied: false });
        expect((refused.errors as string[]).some((e) => e.includes('typed value "$60"'))).toBe(true);
        expect(readFileSync(join(dir, 'topics/20-pets/sop.md'), 'utf8')).toBe(before);
      } finally {
        await cleanup();
      }
    }));

  it('creates a topic with a KB answer and a new fact in one call: a new folder, linked, values in facts.yaml', () =>
    withCopy(async ({ root, dir, hotels }) => {
      try {
        const run = await doss(root);
        const facts = { kind: 'facts', target: 'facts', instruction: JSON.stringify({ updates: [{ path: 'sauna.hours', value: '7 to 10 PM' }, { path: 'sauna.price', value: '$25' }], removals: [] }) };
        const kb = (body: string) => ({ kind: 'kb', target: 'sauna/sauna', instruction: JSON.stringify({ title: 'Sauna', body }) });
        const sauna = sop('sauna', 'Sauna', 'Our sauna is open {{facts.sauna.hours}}, {{facts.sauna.price}} a session.');

        // A KB answer that types the price is refused, and nothing is created.
        const refused = await run1(run, [facts, kb('- Open {{facts.sauna.hours}}. A session costs $25.'), sauna]);
        expect(refused).toMatchObject({ applied: false });
        expect((refused.errors as string[]).some((e) => e.includes('topics/95-sauna/kb.md: literal "$25"'))).toBe(true);
        expect(existsSync(join(dir, 'topics/95-sauna'))).toBe(false);

        const out = await run1(run, [facts, kb('- Open {{facts.sauna.hours}}, {{facts.sauna.price}} a session.'), sauna]);
        expect(out, JSON.stringify(out).slice(0, 600)).toMatchObject({ applied: true });
        expect(readFileSync(join(dir, 'topics/95-sauna/kb.md'), 'utf8')).toContain('---\nid: sauna\ntitle: Sauna\norder: 26\neditable: true\ndepends_on: [facts.sauna.hours, facts.sauna.price]\n---');
        expect(readFileSync(join(dir, 'topics/95-sauna/sop.md'), 'utf8')).toMatch(
          /^---\ntitle: Sauna\nsynced: [0-9a-f]{12}\n---\nOur sauna is open \{\{facts\.sauna\.hours\}\}, \{\{facts\.sauna\.price\}\} a session\.\n\n## Linked files\n\n- Danny's answer: \[kb\.md\]\(kb\.md\)\n- Values: \[facts\.yaml → sauna\.hours, sauna\.price\]\(\.\.\/\.\.\/facts\.yaml\)\n$/,
        );
        expect(readFileSync(join(dir, 'facts.yaml'), 'utf8')).toMatch(/sauna:\n {2}hours: 7 to 10 PM\n {2}price: \$25/);
        expect(renderSop(bundle(hotels))).toContain('Our sauna is open 7 to 10 PM, $25 a session.');
        expect(errors(hotels)).toEqual([]);

        // Deleting the topic removes its whole folder, together with the facts only it used.
        const gone = await run1(run, [
          { kind: 'delete', target: 'sop/sauna', instruction: '' },
          { kind: 'facts', target: 'facts', instruction: JSON.stringify({ updates: [], removals: ['sauna'] }) },
        ]);
        expect(gone, JSON.stringify(gone).slice(0, 600)).toMatchObject({ applied: true });
        expect(existsSync(join(dir, 'topics/95-sauna'))).toBe(false);
      } finally {
        await cleanup();
      }
    }));

  it('adding a KB answer to a topic rewrites its "Linked files"; the topic must be edited or confirmed', () =>
    withCopy(async ({ root, dir, hotels }) => {
      try {
        const run = await doss(root);
        const kb = { kind: 'kb', target: 'pets/pet-treats', instruction: JSON.stringify({ title: 'Pet treats', body: '- Ask at the front desk.' }) };
        expect(await run1(run, [kb])).toMatchObject({ applied: false }); // the topic's files changed without it being confirmed
        const out = await run1(run, [kb], ['pets']);
        expect(out, JSON.stringify(out).slice(0, 600)).toMatchObject({ applied: true });
        expect(readFileSync(join(dir, 'topics/20-pets/sop.md'), 'utf8')).toContain("- Danny's answer: [kb-pet-treats.md](kb-pet-treats.md)\n");
        expect(errors(hotels)).toEqual([]);
      } finally {
        await cleanup();
      }
    }));

  it('a tools.yaml change that removes a generated section rewrites that topic\u2019s "Linked files" and keeps it in step', () =>
    withCopy(async ({ root, dir, hotels }) => {
      try {
        const run = await doss(root);
        const handing = () => bundle(hotels).sop!.sections.find((s) => s.id === 'handing-over')!;
        expect(handing().linked).toContain('"transfer" prompt section');
        const tools = { kind: 'tools', target: 'tools', instruction: JSON.stringify([{ tool: 'transfer_to_manager', channels: [] }]) };
        expect(await run1(run, [tools])).toMatchObject({ applied: true });
        expect(readFileSync(join(dir, 'topics/70-handing-over/sop.md'), 'utf8')).not.toContain('"transfer" prompt section');
        expect(handing().synced).toBe(handing().stamp);
        expect(errors(hotels).filter((e) => e.startsWith('topics/'))).toEqual([]);
      } finally {
        await cleanup();
      }
    }));

  it('a fact or setting change needs no confirm and leaves every topic file as it was', () =>
    withCopy(async ({ root, hotels, put }) => {
      try {
        put('20-pets', PETS);
        const run = await doss(root);
        const out = await run1(run, [
          { kind: 'facts', target: 'facts', instruction: JSON.stringify({ updates: [{ path: 'pets.weight_limit_lbs', value: 15 }], removals: [] }) },
          { kind: 'setting', target: 'min_stay', instruction: JSON.stringify({ default_nights: 2, below_minimum: 'take_message' }) },
        ]);
        expect(out, JSON.stringify(out).slice(0, 600)).toMatchObject({ applied: true });
        expect((out.files as string[]).filter((f) => f.includes('/topics/'))).toEqual([]);
        expect(renderSop(bundle(hotels))).toContain('We welcome pets under 15 pounds');
        expect(errors(hotels)).toEqual([]);
      } finally {
        await cleanup();
      }
    }));

  it('changes a topic and its setting together; undo restores both', () =>
    withCopy(async ({ root, dir, hotels, put }) => {
      try {
        put('50-when-guests-can-book', BOOKING); // the topic in placeholders, so undo brings back no typed values
        const run = await doss(root);
        const sopFile = join(dir, 'topics', '50-when-guests-can-book', 'sop.md');
        const before = { sop: readFileSync(sopFile, 'utf8'), rules: readFileSync(join(dir, 'rules.yaml'), 'utf8') };
        const both = await run1(run, [sop('when-guests-can-book', 'When guests can book', `Guests book by phone or online.\n\n${BOOKING}`), { kind: 'setting', target: 'same_day_booking', instruction: sameDay('21:00') }]);
        expect(both, JSON.stringify(both).slice(0, 600)).toMatchObject({ applied: true });
        expect(readFileSync(join(dir, 'rules.yaml'), 'utf8')).toContain('# Structured rules the tools enforce'); // comments kept
        // Only the changed setting's lines differ: everything else keeps its exact layout.
        const changed = readFileSync(join(dir, 'rules.yaml'), 'utf8').split('\n').filter((l) => !before.rules.split('\n').includes(l));
        expect(changed).toEqual(['  cutoff_time: "21:00"']);
        expect(renderSop(bundle(hotels))).toMatch(/9:00 PM|21:00/);
        expect(errors(hotels)).toEqual([]);

        // Undo of either file restores the whole change.
        expect(await run('undo_change', { path: `hotels/${SLUG}/topics/50-when-guests-can-book/sop.md` })).toMatchObject({ applied: true });
        expect(readFileSync(sopFile, 'utf8')).toBe(before.sop);
        expect(readFileSync(join(dir, 'rules.yaml'), 'utf8')).toBe(before.rules);
      } finally {
        await cleanup();
      }
    }));

  it('a refused edit is retried once with the checker’s findings', () =>
    withCopy(async ({ root }) => {
      try {
        await doss(root);
        const { jsonEditor } = await import('./helpers.js');
        const { hotelWriteTools, setHotelEditor } = await import('../src/doss/tools.js');
        let seen = '';
        setHotelEditor({ ...jsonEditor, EditSopTopic: async (instruction: string) => ((seen = instruction), JSON.parse(instruction.split('\n\nThe previous')[0])) } as typeof jsonEditor);
        const run = (a: object) => (hotelWriteTools.update_hotel.execute as (a: object, c: never) => Promise<Record<string, unknown>>)(a, {} as never);
        expect(await run({ hotel: SLUG, summary: 't', edits: [sop('pets', 'Pets', PETS)] })).toMatchObject({ applied: true });
        expect(seen).not.toContain('previous attempt'); // fine first time: no retry
        const refused = await run({ hotel: SLUG, summary: 't', edits: [sop('pets', 'Pets', `${PETS} Fee: $60.`)] });
        expect(refused).toMatchObject({ applied: false, errors: expect.any(Array) }); // the stand-in can't fix it: the original refusal comes back
        expect(seen).toContain('The previous attempt was refused by the checks');
      } finally {
        await cleanup();
      }
    }));

  it('refuses invalid settings, unknown targets, unknown topics to confirm and other hotels, changing nothing', () =>
    withCopy(async ({ root, dir }) => {
      try {
        const run = await doss(root);
        const rules = readFileSync(join(dir, 'rules.yaml'), 'utf8');
        expect(String((await run1(run, [{ kind: 'setting', target: 'same_day_booking', instruction: sameDay('9pm') }])).reason)).toMatch(/isn.t valid/);
        expect(String((await run1(run, [{ kind: 'setting', target: 'parking', instruction: '{}' }])).reason)).toMatch(/no setting "parking"/);
        expect(String((await run1(run, [{ kind: 'prompt', target: 'identity', instruction: '{}' }])).reason)).toMatch(/locked/);
        expect(String((await run1(run, [], ['spa'])).reason)).toMatch(/no SOP topic "spa" to confirm/);
        expect(await run('update_hotel', { hotel: 'newinn', summary: 't', edits: [{ kind: 'kb', target: 'x', instruction: '{}' }] })).toMatchObject({ applied: false });
        expect(existsSync(join(root, 'hotels', 'newinn'))).toBe(false);
        expect(readFileSync(join(dir, 'rules.yaml'), 'utf8')).toBe(rules);
      } finally {
        await cleanup();
      }
    }));

  it('a new prompt section or KB topic must name its topic; an existing one is found by id in any topic', () =>
    withCopy(async ({ root, dir }) => {
      try {
        const run = await doss(root);
        const kb = JSON.stringify({ title: 'Sauna', body: '- Ask at the front desk.' });
        const prompt = JSON.stringify({ title: 'Sauna', body: '- Mention the sauna at check-in.', used_by: ['voice'], order: 66, allow_literals: [] });
        const reason = async (edits: object[]) => String((await run1(run, edits)).reason);
        expect(await reason([{ kind: 'kb', target: 'sauna', instruction: kb }])).toMatch(/target it as "<topic>\/sauna"/);
        expect(await reason([{ kind: 'prompt', target: 'sauna', instruction: prompt }])).toMatch(/belongs to an SOP topic/);
        expect(await reason([{ kind: 'kb', target: 'spa/sauna', instruction: kb }])).toMatch(/no SOP topic "spa"/);
        expect(await reason([{ kind: 'kb', target: 'pets/wifi', instruction: kb }])).toMatch(/is in topics\/75-amenities\/kb-wifi.md/);
        expect(existsSync(join(dir, 'topics/75-amenities/kb-sauna.md'))).toBe(false);

        // An existing KB topic is edited where it is, and keeps its place in the KB index.
        const wifi = await run1(run, [{ kind: 'kb', target: 'wifi', instruction: JSON.stringify({ title: 'WiFi', body: '- Ask at the front desk.' }) }], ['amenities']);
        expect(wifi, JSON.stringify(wifi).slice(0, 600)).toMatchObject({ applied: true });
        expect(readFileSync(join(dir, 'topics/75-amenities/kb-wifi.md'), 'utf8')).toContain('order: 7\n');
      } finally {
        await cleanup();
      }
    }));
});

describe('special headings in sop.md', () => {
  const fm = '---\ntitle: Hot tub\n---\n';
  const parse = (body: string) => parseSopFile('20-hot-tub', fm + body);
  it('a heading inside a private note is not a section', () => {
    expect(parse('A hot tub.\n\n<!--\n## Not live yet\nold notes\n-->\n\nMore owner text.\n').section).toMatchObject({ notLiveYet: [] });
  });
  it('a heading with a private note or extra words still counts', () => {
    expect(parse('A hot tub.\n\n## Not live yet <!-- ask Bob -->\n- Opens at 9 PM.\n').section).toMatchObject({ body: 'A hot tub.', notLiveYet: ['Opens at 9 PM.'] });
    expect(parse('A hot tub.\n\n## Not live yet (needs code)\n- Opens at 9 PM.\n').section).toMatchObject({ body: 'A hot tub.', notLiveYet: ['Opens at 9 PM.'] });
  });
  it('the words as a plain line are refused, never read as policy', () => {
    expect(parse('A hot tub.\n\n**Not live yet**\n- x\n').problem).toMatch(/write it as "## Not live yet"/);
  });
});
