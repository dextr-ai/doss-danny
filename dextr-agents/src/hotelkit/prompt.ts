import { dannySop } from './sop.js';
import type { Channel, HotelBundle, Section } from './schema.js';

const toolOn = (b: HotelBundle, tool: string, channel: Channel) => !!b.tools[tool]?.channels.includes(channel);

// The meta-prompter's compiler: fills {{facts.x}} / {{rules.x}} from the one place each value lives and
// assembles a channel's system prompt from section files, ordered by `order`. Pure; no I/O.

const REF = /\{\{\s*(facts|rules)\.([\w.]+)\s*\}\}/g;
// Filled from hotel.yaml at render time, so they need no facts.yaml entry.
export const BUILT_IN_FACTS = ['agent_name', 'hotel_name', 'timezone'];

type Values = Pick<HotelBundle, 'facts' | 'rules' | 'hotel'>;

function lookup(root: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), root);
}

function valueOf(v: Values, kind: string, path: string): unknown {
  if (kind === 'rules') return lookup(v.rules, path);
  if (path === 'agent_name') return v.hotel.voice.agent_name;
  if (path === 'hotel_name') return v.hotel.name;
  if (path === 'timezone') return v.hotel.timezone;
  return lookup(v.facts, path);
}

const printable = (x: unknown) => x !== undefined && x !== null && typeof x !== 'object';

/** Replaces {{facts.a.b}} and {{rules.a.0.b}} with their values. Unknown refs are left as written. */
export function renderValues(text: string, v: Values): string {
  return text.replace(REF, (m, kind: string, path: string) => {
    const x = valueOf(v, kind, path);
    return printable(x) ? String(x) : m;
  });
}

/** Every {{facts.x}} / {{rules.x}} ref in a text, as "facts.x" / "rules.x". */
export const valueRefs = (text: string) => [...text.matchAll(REF)].map((m) => `${m[1]}.${m[2]}`);

// The placeholders hotel text may use: {{facts.x}}, {{rules.x}} and (SOP text only) {{explain.<setting>}}.
const KNOWN_PLACEHOLDER = /^\{\{\s*(?:(?:facts|rules)\.[\w.]+|explain\.\w+)\s*\}\}$/;
/** {{...}} (and stray {{ or }}) in a text that isn't a known placeholder, e.g. {{fact.x}} or {{explain.a.b}}: nothing would fill it in. */
export const unknownPlaceholders = (text: string) => [...new Set((text.match(/\{\{[^{}]*\}\}|\{\{|\}\}/g) ?? []).filter((p) => !KNOWN_PLACEHOLDER.test(p)))];

/** Text fields inside rules.yaml that are spoken (and may use {{facts.x}} / {{rules.x}}). */
export function ruleTexts(rules: HotelBundle['rules']): { file: string; body: string }[] {
  const out: { file: string; body: string }[] = [];
  if (rules.cancellation?.base.text) out.push({ file: 'rules.yaml cancellation.base.text', body: rules.cancellation.base.text });
  rules.cancellation?.overrides.forEach((o, i) => o.text && out.push({ file: `rules.yaml cancellation.overrides.${i}.text`, body: o.text }));
  rules.escalation.situations.forEach((x, i) => out.push({ file: `rules.yaml escalation.situations.${i}.when`, body: x.when }));
  rules.events.forEach((e, i) => out.push({ file: `rules.yaml events.${i}.description`, body: e.description }));
  rules.catalog.items.forEach((x, i) => out.push({ file: `rules.yaml catalog.items.${i}.description`, body: x.description }));
  return out;
}

/** Refs in sections, KB and rules.yaml text that don't resolve to a printable value. */
export function findMissingRefs(b: Pick<HotelBundle, 'sections' | 'kb' | 'facts' | 'rules' | 'hotel'>): { file: string; ref: string }[] {
  return missingRefsIn([...b.sections, ...b.kb, ...ruleTexts(b.rules)], b);
}

/** {{facts.x}} / {{rules.x}} refs in these texts that don't resolve to a printable value. */
export function missingRefsIn(texts: { file: string; body: string }[], b: Pick<HotelBundle, 'facts' | 'rules' | 'hotel'>): { file: string; ref: string }[] {
  return texts.flatMap((s) =>
    [...new Set(valueRefs(s.body))]
      .filter((ref) => {
        const [kind, ...rest] = ref.split('.');
        const path = rest.join('.');
        return !(kind === 'facts' && BUILT_IN_FACTS.includes(path)) && !printable(valueOf(b, kind, path));
      })
      .map((ref) => ({ file: s.file, ref })),
  );
}

// ---- sections generated from rules.yaml / kb, so the prompt never restates a rule by hand ----

const ACTION_TEXT = {
  take_message: 'take a message for the manager (call take_message)',
  transfer: 'tell the guest you will connect them with the manager and take a message (call take_message)',
  refuse: 'politely explain we can’t help with that over the phone',
} as const;
// Used when take_message is off for the channel: never point the model at a tool it doesn't have.
const NO_MESSAGE_TEXT = 'explain you can’t arrange that here and ask them to contact the hotel directly';
const TRANSFER_TEXT = 'offer to put them through to the team (call transfer_to_manager; if not transferred, take a message)';

const generated = (id: string, order: number, body: string, channel: Channel): Section => ({
  id,
  order,
  body,
  editable: false,
  locked: true,
  used_by: [channel],
  depends_on: [],
  allow_literals: [],
  file: `(generated from rules.yaml: ${id})`,
});

/** The setting each generated section comes from (an SOP topic showing that setting links to it). */
export const GENERATED_FROM: Record<string, string> = {
  'escalation-rules': 'escalation',
  transfer: 'transfer',
  payments: 'payments',
  'price-quoting': 'price_quoting',
  promotions: 'promotions',
  events: 'events',
};

/** Sections generated for one channel. They only mention tools that are on for that channel. */
export function generatedSections(b: HotelBundle, channel: Channel): Section[] {
  const out: Section[] = [];
  const g = b.rules.escalation.group_booking;
  const transferOn = !!b.rules.transfer?.enabled && toolOn(b, 'transfer_to_manager', channel);
  const act = (a: keyof typeof ACTION_TEXT) =>
    a === 'transfer' && transferOn ? TRANSFER_TEXT : a !== 'refuse' && !toolOn(b, 'take_message', channel) ? NO_MESSAGE_TEXT : ACTION_TEXT[a];
  const lines = [
    ...(g ? [`- A booking inquiry for more than ${g.rooms_over} rooms: ${act(g.action)}.`] : []),
    ...b.rules.escalation.situations.map((s) => `- ${s.when}: ${act(s.action)}.`),
  ];
  if (lines.length) out.push(generated('escalation-rules', 70, `# When to escalate\n\n${lines.join('\n')}`, channel));
  if (transferOn) {
    const t = b.rules.transfer!;
    const situations = t.situations.map((s) => `- ${s.id}: ${s.when}`).join('\n');
    out.push(
      generated(
        'transfer',
        72,
        `# Putting a caller through to the team\n\nOnly for these situations, call transfer_to_manager with the situation id and one sentence on what the guest needs:\n\n${situations}\n\nDon't promise a transfer before calling it. If it comes back transferred: false, don't try again: ${toolOn(b, 'take_message', channel) ? 'offer to take a message (call take_message)' : NO_MESSAGE_TEXT}. For anything else, follow the other instructions.`,
        channel,
      ),
    );
  }
  const payments = b.rules.payments;
  if (payments && b.tools.check_payment?.channels.includes(channel)) {
    const how = (x: string) => (x === 'link' ? 'by a payment link texted to the guest' : 'at the property');
    out.push(
      generated(
        'payments',
        58,
        [
          '# How guests pay',
          '',
          `- Room deposit: ${how(payments.deposit)}. Pet fee: ${how(payments.pet_fee)}. Extras: ${how(payments.extras)}. Gift cards: ${how(payments.gift_cards)}.`,
          `- A payment link works for ${payments.link_expires_minutes} minutes.${payments.wait_on_line ? ' Offer to stay on the line while the guest pays.' : ''}`,
          payments.deposit === 'link'
            ? `- If the deposit isn't paid in time, ${payments.unpaid_deposit === 'cancel' ? 'the booking is cancelled' : 'the booking stays and the team follows up'}: tell the guest this when you send the link.`
            : '',
        ]
          .filter(Boolean)
          .join('\n'),
        channel,
      ),
    );
  }
  const quoting = b.rules.price_quoting?.style;
  if (quoting) {
    out.push(
      generated(
        'price-quoting',
        55,
        `# Saying prices\n\n${quoting === 'total' ? 'Quote the total for the stay, with taxes and fees included: say `price_to_say` from check_availability.' : 'Quote the nightly rate and say taxes and fees apply: say `price_to_say` from check_availability. Give `total_to_say` only if the guest asks for the total.'}`,
        channel,
      ),
    );
  }
  const promos = b.rules.promotions;
  if (promos.length) {
    const lines = promos.map((p) => {
      const rooms = (x: typeof p) =>
        x.applies_to?.includes('rooms')
          ? `. Off room bookings${x.arrival_from || x.arrival_to ? ` for arrivals ${x.arrival_from ?? 'now'} to ${x.arrival_to ?? 'later'}` : ''}${x.code ? ` when the guest gives the code` : ''}`
          : '';
      const tiers = p.tiers?.map((t) => `${t.percent}% off until ${t.until}${t.code ? ` (code ${t.code})` : ''}`).join(', then ');
      return `- ${p.name}, from ${p.from} to ${p.to}: ${p.description}${tiers ? `. ${tiers}` : ''}${p.code ? `. Code: ${p.code}` : ''}${p.url ? `. Link: ${p.url}` : ''}${p.max_amount ? `. Up to $${p.max_amount}` : ''}${p.percent && !p.tiers ? `. ${p.percent}% off` : ''}${rooms(p)}. ${p.mention === 'proactively' ? 'Mention it to callers while it runs.' : 'Mention it only if asked.'}`;
    });
    out.push(generated('promotions', 76, `# Promotions\n\nCompare each offer's dates with today's date: only talk about offers running today, and only the discount that applies today. For an offer on room bookings, pass its code as promo_code to check_availability and create_reservation when the guest uses it: the tools work out whether it applies and the price.\n\n${lines.join('\n')}`, channel));
  }
  if (b.rules.events.length && toolOn(b, 'get_events', channel)) {
    const ev = b.rules.events.map((e) => {
      const when = e.end_date ? `${e.date} to ${e.end_date}` : e.date;
      const price = e.price !== undefined ? `, $${e.price} ${e.price_unit}` : '';
      const seats = e.capacity ? `, limited to ${e.capacity} spots` : '';
      return `- ${e.name} (${when}${price}${seats})`;
    });
    out.push(generated('events', 75, `# Events at the hotel\n\nCall get_events for details and booking instructions before answering questions about these.\n\n${ev.join('\n')}`, channel));
  }
  const sop = dannySop(b);
  if ((b.kb.length || sop.length) && toolOn(b, 'search_knowledge_base', channel)) {
    const sopList = sop.length ? `\n\nThe hotel's own policies (SOP), in the owner's words. Look these up for how the hotel handles something:\n\n${sop.map((s) => `- ${s.title}`).join('\n')}` : '';
    out.push(
      generated(
        'kb-index',
        90,
        `# Knowledge base topics\n\nFor any question about these topics, call search_knowledge_base with 1-3 exact titles before answering. Never guess.\n\n${b.kb.map((k) => `- ${k.title}`).join('\n')}${sopList}`,
        channel,
      ),
    );
  }
  return out;
}

/** The sections a channel runs with, in order: base + hotel files for that channel + generated ones. */
/**
 * Whether a section is part of a channel's prompt: it's used on that channel, and every tool it depends on
 * is switched on there. So turning a tool off in tools.yaml also removes the instructions about it.
 */
export const sectionActive = (b: HotelBundle, s: Pick<Section, 'used_by' | 'depends_on'>, channel: Channel) =>
  s.used_by.includes(channel) && s.depends_on.every((d) => !d.startsWith('tool.') || toolOn(b, d.slice(5), channel));

export function sectionsFor(b: HotelBundle, channel: Channel): Section[] {
  return [...b.sections.filter((s) => sectionActive(b, s, channel)), ...generatedSections(b, channel)].sort((x, y) => x.order - y.order || x.id.localeCompare(y.id));
}

/** Where a prompt section comes from: its file (relative to hotels/ for base, to the hotel for topics), or the setting it's generated from. */
export function sectionSource(s: Pick<Section, 'id' | 'file' | 'locked'>): string {
  if (!s.file.startsWith('(generated')) return s.file;
  const key = GENERATED_FROM[s.id];
  return key ? `generated from rules.${key}` : s.id === 'kb-index' ? 'generated from the KB and SOP titles' : `generated (${s.id})`;
}

/** A channel's prompt as it runs, section by section with where each comes from. Empty sections are left out. */
export function promptWithSources(b: HotelBundle, channel: Channel = 'voice'): { id: string; source: string; body: string }[] {
  return sectionsFor(b, channel)
    .map((s) => ({ id: s.id, source: sectionSource(s), body: renderValues(s.body.replace(/<!--[\s\S]*?-->\s*/g, '').trim(), b) }))
    .filter((s) => s.body);
}

/** The full system prompt for one channel (Danny's voice prompt is channel "voice"). */
export function buildSystemPrompt(b: HotelBundle, channel: Channel = 'voice'): string {
  return promptWithSources(b, channel)
    .map((s) => s.body)
    .join('\n\n');
}

/** Finds KB topics by title (case-insensitive), hotel topics before base ones; values filled in. */
/** KB topics and SOP sections matching the titles Danny asked for (exact title first, then partial). */
export function findKbSections(b: HotelBundle, topics: string[]) {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const pick = <T extends { title: string }>(list: T[], t: string) =>
    list.find((k) => norm(k.title) === norm(t)) ?? list.find((k) => norm(k.title).includes(norm(t)) || norm(t).includes(norm(k.title)));
  const out = new Map<string, { source: 'kb' | 'sop'; title: string; body: string }>();
  for (const t of topics) {
    const k = pick(b.kb, t);
    if (k) out.set(`kb:${k.title}`, { source: 'kb', title: k.title, body: renderValues(k.body.replace(/^#\s+.+\n?/, '').replace(/<!--[\s\S]*?-->\s*/g, '').trim(), b) });
    const s = pick(dannySop(b), t);
    if (s) out.set(`sop:${s.title}`, { source: 'sop', title: s.title, body: s.body });
  }
  return [...out.values()];
}
