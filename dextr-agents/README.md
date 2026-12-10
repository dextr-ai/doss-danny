# dextr-agents

Danny (Vapi voice agent) and DOSS (owner assistant) on Mastra.

```
hotels/                       config-data in the Hotel_reference_prompt (meta-prompter) layout, versioned in git
  _base/prompt/*.md           locked system-prompt sections shared by every hotel (editable: false)
  _base/kb/*.md               locked KB topics
  <slug>/hotel.yaml           identity, PMS, room names, voice, Vapi, personalization
  <slug>/facts.yaml           every value that appears in text, once ({{facts.path}})
  <slug>/rules.yaml           one entry per config type (src/hotelkit/configs), enforced by the tools
  <slug>/tools.yaml           Danny's tools on/off per channel (voice, text)
  <slug>/topics/NN-topic/     one folder per SOP topic (NN orders them):
    sop.md                    THE SOURCE OF TRUTH: the owner's text (frontmatter + placeholders, no typed values)
    prompt.md, prompt-<id>.md the topic's prompt sections: id, editable, used_by, order, depends_on, allow_literals
    kb.md, kb-<id>.md         the topic's KB answers: id, title, editable, depends_on, allow_literals
pms/<provider>/capabilities.yaml   who provides each capability: the PMS API, Dextr PMS, or nobody yet
src/hotelkit/                 pure: schema, loader, linter (pnpm check), prompt compiler, policy rules, SOP
src/hotelkit/configs/         the config registry: one module per config type (schema, explainer, description)
src/pms/resnexus.ts           ResNexus AE client
src/dextr-pms/                Dextr PMS: what ResNexus can't hold (extras orders, pet fees, discounts, booking lookup)
src/mcp/                      MCP servers: resnexus (PMS API), dextr (calls + Dextr PMS), stack (config, tools, SOP)
mcp.json                      the MCP servers DOSS connects to
src/danny/                    tools, Vapi translation, voice profile, personalization, Mastra server (guest-scope)
src/doss/                     DOSS, the master agent (hotel-scope): agent module, instructions.md, file/check tools, MCP client
src/insights.ts               call stats/list/detail queries (dextr MCP)
doss-skills/                  DOSS skills: builtin/ (ours) and learned/ (saved by DOSS, with approval)
```

Danny never calls DOSS. DOSS reads everything else through MCP servers listed in `mcp.json` (`stack_*`,
`resnexus_*`, `dextr_*`); read-only tools run freely, writes (reservations, order status) need a person's approval.
The sandbox is one hotel, `resnexus-19175` (ResNexus sandbox, writes enabled). DOSS is the master agent for the stack: it adds and edits configs, prompt sections, KB topics and backend code directly in the local repo (no tickets or git for now). Every change is backed up in `.doss/backups/` and can be undone; a hotel edit that would break a valid config is reverted automatically; code is written in drafts first.

DOSS is a supervisor (Mastra subagents, `src/doss/mastra/agents/`): it talks with the owner, reads, plans with them
and delegates; it writes neither hotel files nor code itself. The **planner** (read-only) turns a confirmed request
into a spec: which hotel editors a change needs, or 2–5 small code parts with files, acceptance checks and test
scenarios. Four **hotel editors** (sop, settings, prompt, kb) each propose edits of their own kinds into the change's
proposal set (`propose_edits`, `src/doss/proposals.ts`) and preview the whole set on a scratch copy; DOSS then applies
the set once with `apply_change` (one `update_hotel` call, all or nothing), so the checks never see a half-made change.
The **coder** builds one spec part per delegation (a coder delegation without a spec is refused). The **coder**
(`createCodingAgent`, with its host workspace switched off) works only through the draft tools in
`src/doss/draft-tools.ts`: it starts a draft (a throwaway copy of the repo, no `.env` or `data/`), reads, edits and
writes files there in small pieces (code paths only, never hotel files), and runs typecheck, tests and the hotel
linter inside a macOS seatbelt sandbox (Mastra `LocalSandbox` with a profile in `src/doss/drafts.ts`): no network,
nothing in the home folder readable except the draft and `node_modules`, writes only in the draft and temp. It
iterates until the checks pass. The **reviewer** (read-only) then reports bugs, hotel-specific code, settings DOSS
couldn't edit, missing tests and security problems; DOSS tells the owner what it found. Only then can
`apply_code_change(draft_id)` put the draft live, after the code approver approves (`DOSS_CODE_APPROVAL=owner|dextr`,
default `owner`, in `src/doss/policy.ts`), and only if its checks passed on the
current version and the files haven't changed in the repo since. The **researcher** (read-only MCP tools only)
does slow lookups such as call history, as a Mastra background task: DOSS keeps talking and the result comes back
into the thread (Studio streams with `untilIdle`). Step caps per delegation are in `src/doss/subagents.ts`.

## Run

```sh
pnpm install
pnpm danny          # :4111  Vapi tool webhook + Studio (agent "Danny (text test)")
pnpm doss           # :4112  DOSS in Mastra Studio (DOSS_API_KEY), localhost only
pnpm check          # meta-prompter lint: schemas, depends_on, tool switches, PMS capabilities, stray literals
pnpm test           # policy rule tests
pnpm hotel resnexus-19175 [topic | --prompt]   # topics at a glance, one topic in full, or the voice prompt with sources
pnpm vapi:sync resnexus-19175 [--dry-run]   # push compiled prompt + tools + voice profile to Vapi
```

Env comes from `.env` (symlink to the planning folder's `.env`). Models go straight to their provider with its own key
(`ANTHROPIC_API_KEY` for DOSS, BAML edits and call summaries; `OPENAI_API_KEY` for Danny's Studio test agent), with
Anthropic prompt caching on DOSS; the Mastra gateway isn't used. Traces go to the Mastra Platform project when `MASTRA_PLATFORM_ACCESS_TOKEN` is set.

Vapi calls the tools at `PUBLIC_BASE_URL/vapi/<slug>/tools`, so a tunnel to :4111 must be up
(`ngrok http --url=<your-domain> 4111`).

## The SOP is the source of truth

Each hotel's `topics/` folder says how it runs, in the owner's words, one folder per topic (`20-pets/`…). The
topic's `sop.md` is the owner's text; its prompt sections and KB answers sit beside it. The text never types a
value: `{{facts.x}}` brings in a value from facts.yaml, and `{{explain.<setting>}}` shows a whole setting in plain
words (each setting is shown by exactly one topic). To change a value, change the fact or setting, never the
sentence: every topic, prompt and KB answer that uses it follows.

    ---                                          (topics/20-pets/sop.md)
    title: Pets
    synced: 6e433a8149b7
    ---
    We welcome small pets under {{facts.pets.weight_limit_lbs}} pounds ...
    {{explain.pets}}

    ## Not live yet                             (optional: waiting for code; hidden from Danny)
    ## Linked files                             (generated: the topic's files, settings, values)

Danny can look topics up by title through `search_knowledge_base` (values filled in; "Not live yet" sentences and
`danny_reads: false` topics are left out). Owners change their agents by asking DOSS; DOSS starts from the topic
(`stack_show_topic`), has its editors change the fact, setting, prompt or KB it links to and the text, and applies it all with
`apply_change` (all or nothing). "Not live yet" sentences show to owners as "Waiting for the code to be built and
approved" (or, when a Dextr engineer approves code, "Waiting for someone from the team to approve it") until their
code lands. `pnpm check` (`src/hotelkit/sop.ts`) fails on typed values, a setting shown by
no topic or two, a prompt or KB file outside a topic, stale "Linked files", or a topic out of step.

`synced` is a fingerprint of the topic folder's files, written when DOSS puts the topic into effect. A file changed
without re-confirming puts the topic out of step: `pnpm check` fails and Danny stops reading it. Facts and settings
aren't part of it, so changing a value needs no re-confirm. The Dextr team can confirm topics after reviewing them
by hand with `pnpm sop:confirm <slug> [topic ...]`. `pnpm hotel <slug> [topic]` shows each topic, its linked
files, and what reaches Danny on the next call vs after a phone sync. New kinds of settings are modules in
`src/hotelkit/configs/`. ResNexus gaps are filled by Dextr PMS and recorded in `pms/resnexus/capabilities.yaml`.

## What Danny does

Danny answers from the KB and the hotel's SOP, checks availability for one or several rooms (suggesting other dates
when full), books, finds, changes and cancels bookings it made, takes messages, and puts callers through to the
team live for configured situations and hours. Every behaviour is a setting in rules.yaml, editable by DOSS:
`cancellation` (refund tiers by days before arrival), `occupancy`, `alternative_dates`, `reservation_lookup`,
`reservation_changes`, `transfer`, `promotions`, `price_quoting`, plus the earlier pets, deposits, stay rules and
extras. Tools live in `src/danny/tools/`; tools.yaml switches them on per channel and sets what Danny says while
each runs. Sections that depend on a tool drop out of the prompt when the tool is off.

## Dextr PMS, payments and the team's jobs

ResNexus's partner API can't take pet fees, discounts, add-ons, gift cards or payments (see
`pms/resnexus/api-reference.md` and DOSS's `resnexus` skill). Dextr PMS (`src/dextr-pms/`) fills the gaps:

- **Jobs for the team** (`staff_tasks` setting): when Danny books pets, a stay discount, an extra or a gift card, or
  a deposit link expires, a job says what to do by hand in ResNexus. Staff ask DOSS "what's open?" and "done with 12".
- **Payment links** (`payments` setting): deposits, pet fees, extras and gift cards can be paid by a link texted
  during the call, through a Stripe-compatible provider (`src/payments/provider.ts`, the official `stripe` SDK).
  Danny can wait on the line, check the payment and resend the link; the provider's webhook
  (`POST /payments/webhook`, signed) records payments, expiries (keep or cancel the booking, per the setting) and
  refunds. DOSS reads payments (`dextr_list_payments`) and, with approval, refunds through the provider's MCP.

Locally the provider is the separate **fake-stripe** project next to this repo (Stripe's API, checkout pages, signed
webhooks and an MCP server with Stripe's tool names). Settings in `.env`: `STRIPE_API_KEY`, `STRIPE_API_BASE`
(e.g. `http://127.0.0.1:4120`), `STRIPE_WEBHOOK_SECRET`, and `STRIPE_CHECKOUT_PROXY` (fake-stripe's address, so
its checkout pages are served through Danny's public URL for phones). With real Stripe, drop `STRIPE_API_BASE` and
`STRIPE_CHECKOUT_PROXY`.

## How DOSS edits a hotel

Every change to a hotel's configuration goes through `update_hotel`, a list of `{kind, target, instruction}` edits.
Each is a BAML function (`baml_src/edits.baml`, Claude through `ANTHROPIC_API_KEY`) that returns a typed edit: an
SOP topic, prompt section, KB topic, facts patch, one setting (its BAML type built at runtime from the setting's
zod schema) or tool switches. `src/doss/baml-edits.ts` renders them into files (frontmatter, YAML with comments
kept, `depends_on` computed from the text, every topic's "Linked files"), and the batch is applied atomically with
validation and SOP stamps. A new SOP topic makes a new folder; a new prompt section or KB answer must name its topic
(`<topic>/<id>`).

## When does a change go live?

- `rules.yaml`, `facts.yaml` used by tools, KB answers and SOP text: as soon as it's on the branch Danny runs from.
- Prompt sections (including ones generated from settings), KB and SOP titles, tools, voice: after `pnpm vapi:sync <slug>` (the prompt lives in Vapi).

## Voice profile

`src/danny/voice-profile.ts`: Deepgram Nova 3 → GPT-4.1 (temp 0.3) → Vapi Elliot v1, LiveKit smart endpointing,
copied from the live Contigo Ranch assistant. Hotels override `vapi.model|voice|transcriber` in hotel.yaml.

## DOSS memory

DOSS uses all of Mastra's memory features (src/doss/mastra/index.ts): observational memory (recent messages
plus condensed observations, searchable across threads), working memory (a per-owner profile of hotels,
preferences and standing decisions), semantic recall (LibSQL vector store, OpenAI embeddings) and thread
titles. Chats with DOSS happen in Mastra Studio.

## Frontend

Deprioritised: owners use Mastra Studio for now (DOSS chat, approvals, traces). A custom web app comes last.
