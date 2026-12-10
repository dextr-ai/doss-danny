import { CHANNELS, type Channel, type HotelBundle, type KbSection, type Section } from './schema.js';
import { generatedSections, ruleTexts, unknownPlaceholders, valueRefs } from './prompt.js';
import { checkSop } from './sop.js';
import { disallowedLiterals, findLiterals } from './values.js';

// The meta-prompter's linter (`pnpm check`, and DOSS before every submit). Pure: the tool registry
// is passed in so hotelkit doesn't depend on Danny's code.

export type LintIssue = { level: 'error' | 'warning'; file: string; message: string };
export type ToolInfo = { name: string; requires_pms: string[] };

// A whole setting in the explainer's words is for owners: Danny's text (prompt, KB, rules.yaml text) uses single values.
const EXPLAIN_REF = /\{\{\s*explain\./;
const EXPLAIN_ONLY_IN_SOP = '{{explain.<setting>}} only works in SOP text (sop.md): use {{facts.x}} or {{rules.x}} here';

const toolRefs = (body: string, tools: ToolInfo[]) => tools.filter((t) => new RegExp(`\\b${t.name}\\b`).test(body)).map((t) => `tool.${t.name}`);

export function lintBundle(b: HotelBundle, registry: ToolInfo[]): LintIssue[] {
  const issues: LintIssue[] = [];
  const add = (level: LintIssue['level'], file: string, message: string) => issues.push({ level, file, message });
  const enabledOn = (tool: string, channel: Channel) => !!b.tools[tool]?.channels.includes(channel);

  // tools.yaml: known tools, and the PMS can do what each enabled tool needs.
  for (const [name, cfg] of Object.entries(b.tools)) {
    const info = registry.find((t) => t.name === name);
    if (!info) {
      add('error', 'tools.yaml', `unknown tool "${name}" (known: ${registry.map((t) => t.name).join(', ')})`);
      continue;
    }
    if (!cfg.channels.length) continue;
    for (const cap of info.requires_pms) {
      const c = b.capabilities.capabilities[cap];
      if (!c) add('error', 'tools.yaml', `${name} needs capability "${cap}", which pms/${b.capabilities.provider}/capabilities.yaml doesn't list`);
      else if (c.by === 'none') add('error', 'tools.yaml', `${name} needs "${cap}", which nobody provides yet (${c.note ?? 'not built'})`);
    }
  }

  const check = (s: Section | KbSection, channels: readonly Channel[]) => {
    const actual = new Set([...valueRefs(s.body), ...toolRefs(s.body, registry)]);
    const declared = new Set(s.depends_on);
    // Locked base sections are ours; their mismatches are warnings, a hotel's are errors.
    const level = s.locked ? 'warning' : 'error';
    for (const ref of actual) if (!declared.has(ref)) add(level, s.file, `uses ${ref} but depends_on doesn't list it`);
    for (const ref of declared) if (!actual.has(ref)) add('warning', s.file, `depends_on lists ${ref} but the text doesn't use it`);
    for (const ref of actual) {
      if (!ref.startsWith('tool.')) continue;
      const tool = ref.slice(5);
      // A section that declares the tool in depends_on drops out where the tool is off (sectionActive).
      // One that mentions it without declaring it would stay in and point the model at a tool it doesn't have.
      const off = channels.filter((c) => !enabledOn(tool, c) && !declared.has(ref));
      if (off.length) add('error', s.file, `mentions ${tool}, which tools.yaml has off for ${off.join(', ')}`);
    }
    if (!s.locked) {
      for (const lit of disallowedLiterals(s.body, s.allow_literals)) add('error', s.file, `literal "${lit}" in the text: move it to facts.yaml (or rules.yaml) and use {{facts...}}, or list it in allow_literals`);
    }
    if (EXPLAIN_REF.test(s.body)) add('error', s.file, EXPLAIN_ONLY_IN_SOP);
    // A misspelt placeholder ({{fact.x}}) would reach the guest as written. Base sections also use Vapi's own call variables ({{customer.number}}).
    if (!s.locked) for (const p of unknownPlaceholders(s.body)) add('error', s.file, `unknown placeholder "${p}": use {{facts.x}} or {{rules.x}}`);
  };

  for (const s of b.sections) check(s, s.used_by);
  // Generated sections (escalation, events, KB index) must only name tools that are on.
  for (const c of CHANNELS) {
    for (const g of generatedSections(b, c)) {
      for (const t of toolRefs(g.body, registry)) if (!enabledOn(t.slice(5), c)) add('error', g.file, `mentions ${t.slice(5)}, which tools.yaml has off for ${c}`);
    }
  }
  // Spoken text inside rules.yaml: no typed numbers (use {{rules...}} / {{facts...}}), and only placeholders the prompt fills in.
  for (const t of ruleTexts(b.rules)) {
    for (const lit of new Set(findLiterals(t.body))) add('error', t.file, `literal "${lit}" in the text: use {{rules...}} or {{facts...}}`);
    if (EXPLAIN_REF.test(t.body)) add('error', t.file, EXPLAIN_ONLY_IN_SOP);
    for (const p of unknownPlaceholders(t.body)) add('error', t.file, `unknown placeholder "${p}": use {{facts.x}} or {{rules.x}}`);
  }
  // The SOP is the source of truth: every setting, prompt section and KB topic comes from one of its topics.
  for (const i of checkSop(b)) add(i.level, i.file ?? 'topics/', i.message);
  // KB topics are read on any channel where search_knowledge_base is on.
  const kbChannels = CHANNELS.filter((c) => enabledOn('search_knowledge_base', c));
  for (const k of b.kb) check(k, kbChannels);
  return issues;
}
