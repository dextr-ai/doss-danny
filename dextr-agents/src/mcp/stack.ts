import { createTool } from '@mastra/core/tools';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { parse } from 'yaml';
import { CONFIG_TYPES, configType, explainConfig } from '../hotelkit/configs/index.js';
import { listHotels, loadHotel } from '../hotelkit/load.js';
import { lintBundle } from '../hotelkit/lint.js';
import { buildSystemPrompt, findKbSections } from '../hotelkit/prompt.js';
import { checkSop, dannySop, explainContext, linkedFiles, renderSop } from '../hotelkit/sop.js';
import { findTopic, topicSummaries, topicView } from '../hotelkit/topics.js';
import { dannyTools, enabledTools, toolRegistry } from '../danny/tools.js';
import { repoRoot } from '../paths.js';
import { codeApproval, notLiveYetLabel } from '../doss/policy.js';
import { hotelBundle, hotelsDir, READ } from './common.js';

// The agentic stack as MCP tools: what can be configured, what Danny can do, who provides each
// capability, and how a hotel's config compiles. Read-only: changes go through DOSS's file tools.

// How owners see "Not live yet" sentences, from DOSS's code-approval policy (DOSS_CODE_APPROVAL).
const waitingLabel = notLiveYetLabel(codeApproval());

const hotel = z.string().regex(/^[a-z0-9-]+$/).describe('Hotel folder name, e.g. resnexus-19175');
const tool = <S extends z.ZodObject>(id: string, description: string, inputSchema: S, execute: (a: z.infer<S>) => Promise<unknown> | unknown) =>
  createTool({ id, description, inputSchema, execute: async (a) => execute(a as z.infer<S>), ...READ });

function validation(slug: string) {
  const r = loadHotel(hotelsDir(), slug);
  if (!r.ok) return { valid: false, errors: r.errors, warnings: [] as string[] };
  const issues = lintBundle(r.bundle, toolRegistry);
  return {
    valid: !issues.some((i) => i.level === 'error'),
    errors: issues.filter((i) => i.level === 'error').map((i) => `${i.file}: ${i.message}`),
    warnings: issues.filter((i) => i.level === 'warning').map((i) => `${i.file}: ${i.message}`),
  };
}

function capabilityMap(provider: string) {
  const file = parse(readFileSync(join(repoRoot(), 'pms', provider, 'capabilities.yaml'), 'utf8')) as { capabilities: Record<string, { by: string; api?: string; note?: string }> };
  return Object.entries(file.capabilities).map(([name, c]) => ({
    capability: name,
    provided_by: c.by, // resnexus | dextr_pms | none
    api: c.api,
    note: c.note,
    used_by_tools: Object.entries(dannyTools).filter(([, t]) => t.requires_pms.includes(name)).map(([n]) => n),
  }));
}

export const stackTools = {
  list_hotels: tool('list_hotels', 'Hotels Dextr runs agents for: folder name, display name, PMS and whether the config is valid.', z.object({}), () =>
    listHotels(hotelsDir()).map((s) => {
      const r = loadHotel(hotelsDir(), s);
      return r.ok ? { hotel: s, name: r.bundle.hotel.name, pms: r.bundle.hotel.pms.provider, business_id: r.bundle.hotel.pms.business_id, valid: validation(s).valid } : { hotel: s, valid: false };
    }),
  ),

  read_hotel: tool(
    'read_hotel',
    'A hotel’s whole config as loaded: hotel.yaml, facts, rules (by config type), tools per channel, its SOP topics (each a folder topics/NN-<topic>/: title, in step or not, its prompt and KB files, the settings it shows, the facts it uses, how many sentences are not live yet), the shared base sections every hotel has, and validation. show_topic gives one topic in full.',
    z.object({ hotel }),
    ({ hotel }) => {
      const b = hotelBundle(hotel);
      const view = new Map((b.sop?.sections ?? []).map((s) => [s.id, topicView(b, s)]));
      return {
        hotel: b.hotel,
        facts: b.facts,
        rules: b.rules,
        tools: b.tools,
        topics: topicSummaries(b).map((t) => {
          const v = view.get(t.id)!;
          return { ...t, prompt_sections: v.prompt_files, kb_topics: v.kb_files };
        }),
        base: {
          prompt_sections: b.sections.filter((s) => s.locked).map((s) => ({ id: s.id, file: s.file, order: s.order, used_by: s.used_by, depends_on: s.depends_on })),
          kb_topics: b.kb.filter((k) => k.locked).map((k) => ({ id: k.id, file: k.file, title: k.title })),
        },
        validation: validation(hotel),
      };
    },
  ),

  show_topic: tool(
    'show_topic',
    'One SOP topic in full (by id like pets, folder like 20-pets, or title): the owner’s text with values and settings filled in, its Not live yet sentences, its Linked files, the generated prompt sections its settings feed, the settings and facts it uses with their values, and what reaches Danny on the next call vs only after a phone sync. Start every change here.',
    z.object({ hotel, topic: z.string().describe('Topic id (pets), folder (20-pets) or title (Pets)') }),
    ({ hotel, topic }) => {
      const b = hotelBundle(hotel);
      const s = findTopic(b, topic);
      if (!s) return { error: `No topic "${topic}". Topics: ${(b.sop?.sections ?? []).map((x) => x.id).join(', ')}` };
      return { ...topicView(b, s), not_live_yet_shown_as: waitingLabel };
    },
  ),

  validate_hotel: tool('validate_hotel', 'Load and lint a hotel’s config (the same checks as pnpm check).', z.object({ hotel }), ({ hotel }) => validation(hotel)),

  list_config_types: tool(
    'list_config_types',
    'Every kind of setting a hotel can have in rules.yaml (pets, deposit, cancellation, closures, same-day booking, discounts, catalog…): what it controls, whether it can differ per room, its JSON schema, and the hotel’s current value in plain language if a hotel is given.',
    z.object({ hotel: hotel.optional() }),
    ({ hotel }) => {
      const b = hotel ? hotelBundle(hotel) : undefined;
      return CONFIG_TYPES.map((t) => ({
        key: t.key,
        title: t.title,
        description: t.description,
        per_room: t.perRoom,
        schema: z.toJSONSchema(t.schema, { io: 'input', unrepresentable: 'any' }),
        current: b ? (explainConfig(b.rules, t.key, explainContext(b)) ?? '(not set)') : undefined,
      }));
    },
  ),

  explain_config: tool('explain_config', 'One setting of a hotel in plain language plus its raw value.', z.object({ hotel, key: z.string() }), ({ hotel, key }) => {
    const b = hotelBundle(hotel);
    if (!configType(key)) return { error: `No config type ${key}. Use list_config_types.` };
    return { key, plain: explainConfig(b.rules, key, explainContext(b)) ?? '(not set)', value: (b.rules as Record<string, unknown>)[key] };
  }),

  list_agent_tools: tool(
    'list_agent_tools',
    'Danny’s tools: what each does, which PMS capabilities it needs, and (for a hotel) which channels it’s on in tools.yaml.',
    z.object({ hotel: hotel.optional() }),
    ({ hotel }) => {
      const b = hotel ? hotelBundle(hotel) : undefined;
      return Object.entries(dannyTools).map(([name, t]) => ({
        name,
        description: t.description,
        requires_capabilities: t.requires_pms,
        channels: b ? (['voice', 'text'] as const).filter((c) => enabledTools(b, c).includes(name as never)) : undefined,
      }));
    },
  ),

  list_capabilities: tool(
    'list_capabilities',
    'What the hotel’s PMS can and can’t do: each capability with who provides it (resnexus = PMS API, dextr_pms = Dextr fills the gap, none = not built yet), the API used, and the Danny tools that need it.',
    z.object({ hotel }),
    ({ hotel }) => {
      const b = hotelBundle(hotel);
      return { provider: b.hotel.pms.provider, capabilities: capabilityMap(b.hotel.pms.provider) };
    },
  ),

  preview_prompt: tool(
    'preview_prompt',
    'Danny’s compiled system prompt for a hotel and channel, as it will run (voice = phone).',
    z.object({ hotel, channel: z.enum(['voice', 'text']).default('voice') }),
    ({ hotel, channel }) => ({ prompt: buildSystemPrompt(hotelBundle(hotel), channel) }),
  ),

  render_sop: tool(
    'render_sop',
    'The hotel’s SOP (topics/NN-<topic>/sop.md, the source of truth) as owners read it: each topic in their words with values and settings filled in, what is waiting for approval (Not live yet), and anything out of step. Also the raw sections and all SOP issues.',
    z.object({ hotel }),
    ({ hotel }) => {
    const b = hotelBundle(hotel);
    return {
      rendered: renderSop(b, waitingLabel),
      sections: b.sop?.sections.map((s) => ({ id: s.id, file: s.file, title: s.title, danny_reads: s.danny_reads, text: s.body, not_live_yet: s.notLiveYet, linked_files: linkedFiles(b, s) })) ?? null,
      issues: checkSop(b),
    };
    },
  ),

  search_kb: tool(
    'search_kb',
    'Danny’s knowledge-base search for a hotel, exactly as Danny runs it on a call: the KB answers and SOP sections he would read for these topic titles (exact title first, then partial), with values filled in. Without topics, lists the titles Danny can pick from.',
    z.object({ hotel, topics: z.array(z.string()).max(5).default([]).describe('Topic titles, e.g. ["Pets", "Bike rental"]') }),
    ({ hotel, topics }) => {
      const b = hotelBundle(hotel);
      const titles = { kb: b.kb.map((k) => k.title), sop: dannySop(b).map((s) => s.title) };
      return topics.length ? { sections: findKbSections(b, topics), titles } : { titles };
    },
  ),
};
