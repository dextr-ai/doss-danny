import { z } from 'zod';

// Every hotel folder under hotels/<slug>/ is validated against these schemas.
// DOSS edits the files; Danny reads them. Nothing here does I/O.


export const HotelSchema = z.object({
  slug: z.string(),
  name: z.string(),
  timezone: z.string(),
  // Room types (PMS unit group id -> name), so per-room settings can be explained by name.
  rooms: z.record(z.string(), z.string()).default({}),
  pms: z.object({
    provider: z.literal('resnexus'),
    business_id: z.string(),
    // Writes (add/modify/cancel) only when true. Keep false on live properties until go-live.
    write_enabled: z.boolean().default(false),
    // Unit groups that are not lodging (parking, firepits, jeeps) are hidden from guests.
    hidden_unit_groups: z.array(z.union([z.number(), z.string()]).transform(String)).default([]),
  }),
  voice: z
    .object({
      agent_name: z.string().default('Danny'),
      first_message: z.string().optional(),
      lookup_filler: z.string().default('Gimme a sec...'),
      // Words the transcriber should listen for: hotel name, room names, local place names.
      keyterms: z.array(z.string()).default([]),
    })
    .prefault({}),
  // Per-hotel overrides of the Dextr voice profile (src/danny/voice-profile.ts). Omit to use the defaults.
  vapi: z
    .object({
      assistant_id: z.string().optional(),
      model: z.object({ provider: z.string(), model: z.string(), temperature: z.number().optional() }).optional(),
      voice: z.record(z.string(), z.unknown()).optional(),
      transcriber: z.record(z.string(), z.unknown()).optional(),
      end_call_message: z.string().optional(),
    })
    .prefault({}),
  // Texts Danny's tools send or write. {placeholders} are filled in by the tool that uses them.
  messages: z
    .object({
      // SMS after a booking: {hotel} {confirmations} {arrival} {departure} {guests}
      booking_sms: z.string().default("{hotel}: you're booked! Confirmation {confirmations}, {arrival} to {departure}, {guests}. Reply here with any questions."),
      // SMS after a cancellation: {hotel} {confirmation}
      cancellation_sms: z.string().default('{hotel}: your booking {confirmation} is cancelled. Reply here with any questions.'),
      // First line of the note on every reservation Danny makes in the PMS.
      partner_note: z.string().default('Booked by Dextr AI phone agent.'),
    })
    .prefault({}),
  // Caller personalization: before pickup, Danny loads the caller's history at this hotel.
  personalization: z
    .object({
      enabled: z.boolean().default(false),
      greet_by_name: z.boolean().default(true),
      retention_days: z.number().int().positive().default(365),
      // Greeting for a returning caller whose name we know. {{first_name}} is filled in.
      returning_greeting: z.string().optional(),
    })
    .prefault({}),
});

// rules.yaml is defined by the config registry (src/hotelkit/configs): one module per config type.
export { RulesSchema, type Rules } from './configs/index.js';
import type { Rules } from './configs/index.js';
import type { SopDoc } from './sop.js';

// ---- meta-prompter files (format of Hotel_reference_prompt) ----

export const CHANNELS = ['voice', 'text'] as const;
export type Channel = (typeof CHANNELS)[number];

const DependsOn = z.array(z.string().regex(/^(facts|rules|tool)\.[\w.]+$/, 'expected facts.<path>, rules.<path> or tool.<name>')).default([]);
const Literals = z.array(z.union([z.string(), z.number()]).transform(String)).default([]);

/** Frontmatter of a system prompt section: hotels/_base/prompt/NN-<id>.md, or a hotel topic's prompt*.md */
export const SectionMetaSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  editable: z.boolean().default(true),
  used_by: z.array(z.enum(CHANNELS)).min(1).default(['voice', 'text']),
  // Assembly order. Base sections use 10-59; hotel sections usually 60-69; generated ones 70+.
  order: z.number().int().min(0).max(100).default(60),
  depends_on: DependsOn,
  // Literal numbers/amounts allowed in the text (everything else must come from facts or rules).
  allow_literals: Literals,
});

/** Frontmatter of a knowledge base topic: hotels/_base/kb/NN-<id>.md, or a hotel topic's kb*.md */
export const KbMetaSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  title: z.string(),
  editable: z.boolean().default(true),
  depends_on: DependsOn,
  allow_literals: Literals,
  sample: z.boolean().default(false), // example content the owner should replace
  // Position in the KB index Danny reads (hotel topics; lower first, then base topics).
  order: z.number().int().min(0).optional(),
});

/** hotels/<slug>/tools.yaml: which of Danny's tools are on, per channel. Schemas live in code. */
export const ToolsConfigSchema = z.record(
  z.string(),
  z.object({
    channels: z.array(z.enum(CHANNELS)).default([]), // empty = off
    description: z.string().optional(), // overrides the default description given to the model
    filler: z.string().optional(), // what Danny says while the tool runs (default: voice.lookup_filler)
  }),
);

/** pms/<provider>/capabilities.yaml: who provides each capability for hotels on that PMS. */
export const CapabilitiesSchema = z.object({
  provider: z.string(),
  capabilities: z.record(
    z.string(),
    z.object({
      by: z.string().describe('the PMS provider, "dextr_pms" (Dextr fills the gap), or "none" (not built)'),
      api: z.string().optional(),
      note: z.string().optional(),
    }),
  ),
});

export type SectionMeta = z.infer<typeof SectionMetaSchema>;
export type KbMeta = z.infer<typeof KbMetaSchema>;
export type ToolsConfig = z.infer<typeof ToolsConfigSchema>;
export type Capabilities = z.infer<typeof CapabilitiesSchema>;

/** A parsed markdown file: frontmatter + body, with where it came from. */
export type Section = SectionMeta & { file: string; body: string; locked: boolean };
export type KbSection = KbMeta & { file: string; body: string; locked: boolean };

export type Hotel = z.infer<typeof HotelSchema>;
export type Facts = Record<string, unknown>;


/** A fully loaded hotel: everything Danny needs, nothing else. */
export type HotelBundle = {
  hotel: Hotel;
  rules: Rules;
  facts: Facts;
  tools: ToolsConfig;
  capabilities: Capabilities;
  sections: Section[]; // base (locked) + hotel prompt sections
  kb: KbSection[]; // base (locked) + hotel KB topics
  sop: SopDoc | null; // topics/*/sop.md: the source of truth, in the owner's words (checked by the linter, never blocks loading)
};
