import { explainConfig } from './configs/index.js';
import { generatedSections, renderValues, valueRefs, type promptWithSources } from './prompt.js';
import { CHANNELS, type HotelBundle } from './schema.js';
import { checkSection, dannySop, explainContext, linkedFiles, renderSopText, topicLinks, WAITING_LABEL, type SopSection } from './sop.js';

// A hotel seen topic by topic: what each SOP topic says, the files and values it links to, and how its parts reach
// Danny. Used by `pnpm hotel` and the stack MCP (read_hotel, show_topic). Pure; no I/O.

const folderName = (s: SopSection) => s.file.split('/')[1]; // topics/20-pets/sop.md -> 20-pets
const baseName = (file: string) => file.slice(file.lastIndexOf('/') + 1);
const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** A topic by id (pets), folder name (20-pets) or title (Pets). */
export function findTopic(b: HotelBundle, key: string): SopSection | undefined {
  const all = b.sop?.sections ?? [];
  return all.find((s) => s.id === key || folderName(s) === key) ?? all.find((s) => norm(s.title) === norm(key));
}

/** The errors that put a topic out of step with the agents (stale links, unconfirmed files, typed values…). */
const stepProblems = (b: HotelBundle, s: SopSection) => checkSection(b, s).filter((i) => i.level === 'error').map((i) => i.message);

/** One line's worth about each topic: its folder, title, whether it's in step, its files, settings, facts and waiting items. */
export function topicSummaries(b: HotelBundle) {
  return (b.sop?.sections ?? []).map((s) => {
    const l = topicLinks(b, s);
    return {
      id: s.id,
      folder: folderName(s),
      title: s.title,
      in_step: stepProblems(b, s).length === 0,
      danny_reads: s.danny_reads,
      files: [...l.prompts, ...l.kb],
      settings: l.settings,
      facts: l.facts,
      not_live_yet: s.notLiveYet.length,
    };
  });
}
export type TopicSummary = ReturnType<typeof topicSummaries>[number];

/** Everything about one topic: the owner's text as rendered, what waits for code, its linked files and what reaches Danny when. */
export function topicView(b: HotelBundle, s: SopSection) {
  const l = topicLinks(b, s);
  const dir = s.file.slice(0, -'sop.md'.length);
  const own = <T extends { file: string; locked: boolean }>(xs: T[]) => xs.filter((x) => !x.locked && x.file.startsWith(dir));
  const prompts = own(b.sections);
  const kb = own(b.kb);
  const ctx = explainContext(b);
  // Generated sections the topic's settings feed, as the first channel that has them renders them.
  const generated = l.generated.map(([id, key]) => {
    const g = CHANNELS.flatMap((c) => generatedSections(b, c)).find((x) => x.id === id);
    return { id, from: `rules.${key}`, body: g ? renderValues(g.body, b) : '' };
  });
  const promptValues = [...new Set(prompts.flatMap((p) => valueRefs(p.body)))];
  const tools = [...new Set(prompts.flatMap((p) => p.depends_on.filter((d) => d.startsWith('tool.')).map((d) => d.slice(5))))];
  const problems = stepProblems(b, s);
  const read = dannySop(b).some((x) => x.title === s.title);
  const titles = [...(read ? [`"${s.title}" (SOP)`] : []), ...kb.map((k) => `"${k.title}" (KB)`)];

  return {
    id: s.id,
    folder: folderName(s),
    file: s.file,
    title: s.title,
    danny_reads: s.danny_reads,
    sample: s.sample,
    in_step: problems.length === 0,
    problems,
    text: renderSopText(s.body, b),
    not_live_yet: s.notLiveYet.map((x) => renderSopText(x, b)),
    linked_files: linkedFiles(b, s),
    prompt_files: prompts.map((p) => ({ id: p.id, file: baseName(p.file), channels: p.used_by, order: p.order, depends_on: p.depends_on })),
    kb_files: kb.map((k) => ({ id: k.id, file: baseName(k.file), title: k.title })),
    settings: l.settings.map((key) => ({ key, plain: explainConfig(b.rules, key, ctx) ?? '(not set)' })),
    facts: l.facts.map((path) => ({ path, value: renderValues(`{{facts.${path}}}`, b) })),
    generated,
    danny: {
      // Read on every call: settings, KB answers, SOP lookups.
      live: [
        read
          ? `SOP lookup: Danny reads "${s.title}" when he looks it up`
          : `SOP lookup: none (${!s.danny_reads ? 'internal topic' : !s.body ? 'everything is under Not live yet' : 'out of step: Danny reads it again once DOSS confirms it'})`,
        ...l.settings.map((k) => `Setting rules.${k}`),
        ...kb.map((k) => `KB answer ${baseName(k.file)} ("${k.title}")`),
        ...(l.facts.length ? [`Values in the SOP text and KB answers: facts.${l.facts.join(', facts.')}`] : []),
      ],
      // Compiled into the phone agent: reach calls after sync_phone_agent.
      after_phone_sync: [
        ...prompts.map((p) => `Prompt section ${baseName(p.file)} (${p.used_by.join(', ')})`),
        ...generated.map((g) => `Generated prompt section "${g.id}" (from ${g.from})`),
        ...(promptValues.length ? [`Values in prompt sections: ${promptValues.join(', ')}`] : []),
        ...(tools.length ? [`Tools: ${tools.join(', ')}`] : []),
        ...(titles.length ? [`Titles in Danny's topic list: ${titles.join(', ')}`] : []),
      ],
    },
  };
}
export type TopicView = ReturnType<typeof topicView>;

// ---- plain-text formats for pnpm hotel ----

const list = (xs: string[]) => (xs.length ? xs.join(', ') : '-');

/** One line per topic. */
export function formatTopicList(rows: TopicSummary[]): string {
  return rows
    .map((r) =>
      [
        `${r.in_step ? '✓' : '✗'} ${r.folder.padEnd(28)} ${r.title}${r.danny_reads ? '' : ' (internal)'}`,
        `files: ${list(r.files)}`,
        `settings: ${list(r.settings)}`,
        `facts: ${list(r.facts)}`,
        ...(r.not_live_yet ? [`not live yet: ${r.not_live_yet}`] : []),
      ].join(' | '),
    )
    .join('\n');
}

/** One topic, as the owner reads it and as it reaches Danny. */
export function formatTopicView(v: TopicView, waitingLabel = WAITING_LABEL): string {
  const bullets = (xs: string[]) => (xs.length ? xs.map((x) => `- ${x}`).join('\n') : '- none');
  return [
    `# ${v.title}  (${v.file}${v.in_step ? ', in step' : ', OUT OF STEP'})`,
    v.problems.length ? `Problems:\n${bullets(v.problems)}` : '',
    v.text,
    v.not_live_yet.length ? `## Not live yet (${waitingLabel.toLowerCase()})\n${bullets(v.not_live_yet)}` : '',
    `## Linked files\n${v.linked_files.join('\n')}`,
    ...v.generated.map((g) => `## Generated prompt section "${g.id}" (from ${g.from})\n${g.body}`),
    `## Reaches Danny on the next call\n${bullets(v.danny.live)}`,
    `## Reaches phone calls after a phone sync\n${bullets(v.danny.after_phone_sync)}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** A channel's prompt with a source line before each section. */
export function formatPromptWithSources(sections: ReturnType<typeof promptWithSources>): string {
  return sections.map((s) => `──── ${s.source.startsWith('generated') ? s.source : `from ${s.source}`} ────\n${s.body}`).join('\n\n');
}
