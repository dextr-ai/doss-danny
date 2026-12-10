---
name: change-hotel-config
description: Start here for any change. Map of where everything lives (SOP topic folders, setting types, facts, prompt, KB, code) and the general flow.
---

# Where things go

| Change | File | Notes |
|---|---|---|
| **The source of truth**: how the hotel runs, in the owner's words | `hotels/<slug>/topics/NN-<topic>/sop.md` | One folder per topic. Every change starts here (`stack_show_topic`); Danny can look topics up. See skill `sop`. |
| Something a tool calculates or enforces (pets per room, deposits, cancellation, minimum nights, same-day cut-off, discounts, closures, group size, events, extras for sale) | `hotels/<slug>/rules.yaml` | One key per **config type**. `stack_list_config_types` gives each type's schema and the current value. Prompt/KB text shows a value with `{{rules.path}}`. |
| A value that appears in text (price, phone, time, address) | `hotels/<slug>/facts.yaml` | `{{facts.path}}` in SOP, prompt and KB text. Change once, every mention updates; never type a value into text. |
| How Danny talks or behaves in a situation | `hotels/<slug>/topics/NN-<topic>/prompt.md` or `prompt-<id>.md` | In the topic it belongs to. See skill `prompt-sections`. |
| Answers to guest questions | `hotels/<slug>/topics/NN-<topic>/kb.md` or `kb-<id>.md` | In the topic it belongs to. See skill `knowledge-base`. |
| Which tools are on, per channel | `hotels/<slug>/tools.yaml` | `{ channels: [voice, text] }`; empty list = off. `stack_list_agent_tools` lists them. |
| Identity, room names, voice, Vapi, personalization | `hotels/<slug>/hotel.yaml` | `rooms:` maps unit group id → name. The `pms` block needs `apply_code_change`. |
| A new kind of setting | `src/hotelkit/configs/` + logic + tests | See skill `new-config-field`. |
| What the PMS can or can't do | `pms/<provider>/capabilities.yaml` | See skill `pms-capabilities`. |

`hotels/_base/` holds locked sections every hotel shares. Never edit them. Files with `editable: false` are locked too.

# How edits work

Hotel files change in one **change** at a time: the hotel editors propose edits for a change id, each its own kinds (settings editor: setting, unset_setting, facts, tools; sop editor: sop; prompt editor: prompt; kb editor: kb; each deletes its own files), and `apply_change` applies the whole set at once (one `update_hotel` call inside). Each edit is `{kind, target, instruction}`:

| kind | target | what it changes |
|---|---|---|
| sop | topic id (e.g. `pets`) | an SOP topic, in the owner's words (a new id creates `topics/NN-<id>/`) |
| setting | setting key (e.g. `cancellation`) | one setting in rules.yaml (validated against its schema) |
| unset_setting | setting key | removes a setting |
| facts | `facts` | values in facts.yaml (comments kept) |
| prompt | section id; a new one as `<topic>/<id>` | a hotel prompt section (not the locked base ones) |
| kb | KB topic id; a new one as `<topic>/<id>` | a KB answer |
| tools | `tools` | which of Danny's tools are on, per channel, with fillers |
| delete | `prompt/<id>`, `kb/<id>` or `sop/<topic>` | removes that file (`sop/<topic>`: the whole folder) |

Edits run in that order (facts and settings first), so a new KB answer can use a fact added in the same change. A new prompt section or KB answer always names its topic (`amenities/sauna`; `<topic>/<topic>` is the folder's `prompt.md` / `kb.md`). Every topic's "Linked files" is rewritten for you. The sop editor re-confirms topics whose prompt or KB files changed but whose text is still right. hotel.yaml (identity, PMS, voice) can't be changed here: the `pms` block or a new hotel go through `apply_code_change`.

# Flow

1. Task checklist.
2. Read the topic first: `stack_read_hotel` (the list of topics), `stack_show_topic` (its text and linked files), then what it links to: `stack_explain_config`, `read_file`; `stack_list_capabilities` if the PMS is involved.
3. Clarify with the owner (`ask_user` for choices). Work out the change to the fact, setting, prompt or KB, then the SOP text in their words with placeholders; confirm both. To change a value, change the fact or setting, never the sentence.
4. Code needed? Skill `backend-change`: the planner's spec, the coder part by part until checks pass, the reviewer, you tell the owner what it found, then `apply_code_change` with the `draft_id` (approved), then `run_checks`.
5. The editors the plan needs, each with the change id, the hotel and its part in plain words with the exact values (e.g. settings editor: the pets setting; sop editor: the pets topic; kb editor: the pets answer). Each previews the whole change and reports `ready` or `waiting` for another editor. When all are `ready`, `apply_change` once: it's validated at the end (typed values, linked files, every setting shown once) and changes nothing if it fails.
6. `run_checks`, show the topic from `stack_show_topic`, explain the effect, list `recent_changes`. `undo_change` if the owner changes their mind.

# Going live

Every hotel edit returns `phone_agent`: either live on the next call (tool rules, KB content, SOP), or it changed Danny's voice prompt, tools or voice and needs a phone sync (prompt sections, tools.yaml, facts or rules a prompt section shows, escalation situations, events, KB titles, voice settings). Tell the owner which applies. If it needs a sync, tell the owner what is live now and what reaches phone calls only after the update, then ask with `ask_user` whether to update the phone agent now. Call `sync_phone_agent` only after they say yes. A person still approves it.
