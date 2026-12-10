// DOSS's typed edits to a hotel's meta-prompt. Each function returns a validated structure; our code renders
// it into the file (src/doss/baml-edits.ts), computes depends_on, and applies the whole change atomically.

// ---- shared rules every edit follows ----
template_string MetaPromptRules() #"
  How a hotel's agent configuration is written (the meta-prompter format):
  - Every value that appears in text (times, prices, phone numbers, sizes, distances, counts) lives ONCE in
    facts.yaml or rules.yaml. Prompt sections and KB topics refer to it as {{ "{{facts.path}}" }} or
    {{ "{{rules.path}}" }}; they never contain typed digits. Use only paths listed in the context.
  - Prompt sections are instructions to Danny, the phone agent: short, plain imperative bullets or steps.
    Name a tool only if it is listed as on in the context.
  - KB topics are answers Danny looks up: factual, guest-facing, short bullets.
  - SOP topics are the owner's own words about how the hotel runs, in plain language. SOP text never types a
    value: use {{ "{{facts.x}}" }}, or show a whole setting with {{ "{{explain.x}}" }} (on its own line; the context
    shows what each one says, and each setting is shown by exactly one topic). If the value doesn't exist yet,
    add it with a facts edit in the same update_hotel call. Sentences waiting for code go in not_live_yet.
  - {{ "{{explain.x}}" }} works only in an SOP topic's body: never in not_live_yet, prompt sections, KB topics
    or text inside settings. No other kind of {{ "{{...}}" }} placeholder exists.
  - Change only what the request asks. Keep everything else exactly as it is, word for word.
  - Never invent policies, prices or facts that the request or the context doesn't give you.
"#

// ---- SOP topic ----
class SopTopicEdit {
  title string @description("The topic's title, in the owner's words, with no numbers in it")
  body string @description("Markdown body in the owner's words, values only as {{ \"{{facts.x}}\" }} / {{ \"{{rules.x}}\" }} and whole settings as {{ \"{{explain.x}}\" }}; no title line, no HTML comments, no 'Not live yet' or 'Linked files' sections")
  not_live_yet string[] @description("Sentences waiting for new code, one per item, not repeated in body: only those the request says are waiting for code, plus any already under 'Not live yet' in the current topic that still apply. Usually empty. They may hold typed values, never {{ \"{{explain.x}}\" }}. Danny never reads them")
  danny_reads bool @description("false only for internal staff procedures Danny must never read to guests")
}

function EditSopTopic(request: string, current: string, context: string) -> SopTopicEdit {
  client Editor
  prompt #"
    {{ MetaPromptRules() }}

    You are writing one SOP topic for a hotel.

    Context (what exists in this hotel's configuration):
    {{ context }}

    The topic as it is now (empty if it's new):
    ---
    {{ current }}
    ---

    The change to make: {{ request }}

    Keep the current topic's 'Not live yet' sentences unless the change is about them. Leave out its 'Linked files'
    section and frontmatter: code writes those.

    {{ ctx.output_format }}
  "#
}

// ---- prompt section ----
class PromptSectionEdit {
  title string @description("The section heading (without '#'); may use {{ \"{{facts...}}\" }}")
  body string @description("Markdown body without the heading; values only as {{ \"{{facts.x}}\" }} / {{ \"{{rules.x}}\" }}")
  used_by ("voice" | "text")[] @description("Which agents use it: voice (phone) and/or text")
  order int @description("Position in the prompt: hotel sections use 60 to 89; keep the current order when editing")
  allow_literals string[] @description("Typed values that must stay as written, only when no fact or setting holds them (rare); usually empty. Never a price, fee, count or time that a setting or fact has: refer to it instead")
}

function EditPromptSection(request: string, current: string, context: string) -> PromptSectionEdit {
  client Editor
  prompt #"
    {{ MetaPromptRules() }}

    You are writing one section of the phone agent's system prompt for a hotel.

    Context:
    {{ context }}

    The section as it is now (empty if it's new):
    ---
    {{ current }}
    ---

    The change to make: {{ request }}

    {{ ctx.output_format }}
  "#
}

// ---- KB topic ----
class KbTopicEdit {
  title string @description("The topic title Danny looks up; unique in the hotel")
  body string @description("Markdown body without the title line; values only as {{ \"{{facts.x}}\" }} / {{ \"{{rules.x}}\" }}")
}

function EditKbTopic(request: string, current: string, context: string) -> KbTopicEdit {
  client Editor
  prompt #"
    {{ MetaPromptRules() }}

    You are writing one knowledge base topic for a hotel's phone agent.

    Context:
    {{ context }}

    The topic as it is now (empty if it's new):
    ---
    {{ current }}
    ---

    The change to make: {{ request }}

    {{ ctx.output_format }}
  "#
}

// ---- facts.yaml ----
class FactSet {
  path string @description("Dotted path in facts.yaml, e.g. checkin.window or property.lake_acres")
  value string | int | float | bool
}

class FactsPatch {
  updates FactSet[] @description("Values to add or change")
  removals string[] @description("Dotted paths to delete; only when the request removes something")
}

function EditFacts(request: string, current: string, context: string) -> FactsPatch {
  client Editor
  prompt #"
    {{ MetaPromptRules() }}

    You are changing a hotel's facts.yaml (values that appear in the agent's text). Reuse existing paths when
    the value already has one; add new paths only for new values, grouped under a sensible existing parent.

    Context:
    {{ context }}

    facts.yaml now:
    ---
    {{ current }}
    ---

    The change to make: {{ request }}

    {{ ctx.output_format }}
  "#
}

// ---- one setting in rules.yaml (its type is built at runtime from the setting's schema) ----
class SettingValue {
  @@dynamic
}

function EditSetting(setting: string, description: string, current: string, request: string, context: string) -> SettingValue {
  client Editor
  prompt #"
    {{ MetaPromptRules() }}

    You are changing one setting in a hotel's rules.yaml. Return the whole new value of the setting.

    Setting: {{ setting }}
    What it controls: {{ description }}
    Current value (JSON, "null" if it isn't set yet): {{ current }}

    Context:
    {{ context }}

    The change to make: {{ request }}

    {{ ctx.output_format }}
  "#
}

// ---- tools.yaml ----
class ToolSwitch {
  tool string @description("A tool name from the context")
  channels ("voice" | "text")[] @description("Where it's on; empty turns it off")
  description string? @description("Only to override what the model is told about the tool")
  filler string? @description("What Danny says while the tool runs, if the request sets it")
}

function EditToolSwitches(request: string, current: string, context: string) -> ToolSwitch[] {
  client Editor
  prompt #"
    {{ MetaPromptRules() }}

    You are changing which of the phone agent's tools are on, per channel. Return only the tools the request
    changes, each with its full new setting.

    tools.yaml now:
    ---
    {{ current }}
    ---

    Context:
    {{ context }}

    The change to make: {{ request }}

    {{ ctx.output_format }}
  "#
}
