---
name: sop
description: Change a hotel's SOP (hotels/<slug>/topics/NN-<topic>/sop.md, the source of truth, in the owner's words) and make the agents follow it. Use for every owner request.
---

# Topic folders

Each SOP topic is a folder, `hotels/<slug>/topics/NN-<topic>/` (about the property, rooms, pets, deposits, cancellations, when guests can book, prices and discounts, handing over to the team, extras, arrival and departure…). NN orders them (10, 15, 20… a new topic gets the next free number in steps of 5). The folder holds:

- `sop.md`: the owner's text for the topic.
- `prompt.md` / `prompt-<id>.md`: how Danny behaves for this topic (skill `prompt-sections`).
- `kb.md` / `kb-<id>.md`: Danny's answers to guest questions about it (skill `knowledge-base`).

A `sop.md`:

```markdown
---
title: Pets
synced: 6e433a8149b7
---
We welcome small pets under {{facts.pets.weight_limit_lbs}} pounds, but only in some rooms, and guests must tell us when they book.

{{explain.pets}}

The pet fee is paid when the guest books, the way set out under Deposits and payments.

## Not live yet

- Pets get a welcome treat at check-in.

## Linked files

- Danny's instructions: [prompt.md](prompt.md)
- Danny's answer: [kb.md](kb.md)
- Settings: [rules.yaml → pets](../../rules.yaml)
- Values: [facts.yaml → pets.weight_limit_lbs](../../facts.yaml)
```

- Frontmatter: `title` (the owner's name for the topic; Danny looks it up by it: unique, no values), `danny_reads: false` for an internal topic (staff procedures), `sample: true` for example content, `allow_literals` (rare: a typed value that must stay, like a year in a name), `synced` (written when a change puts the topic into effect, never by hand).
- **No typed values in the text.** `{{facts.x}}` for a value; `{{explain.<setting>}}` shows a whole setting in plain words. Each setting is shown by exactly one topic; other topics refer to it in words. A value that doesn't exist yet is added as a fact (the settings editor) in the same change.
- **To change a value, change the fact or setting, never the sentence.** Every topic, prompt and KB file that uses it follows.
- **`## Not live yet`**: sentences waiting for code. Owners see them under the waiting label your instructions give (it depends on who approves code); Danny never reads them. They may type values (their settings don't exist yet). When the code is live, move them into the text with placeholders. Never use it to hide a mismatch.
- **`## Linked files`** is generated from the folder's files, the settings and facts the text uses, and the prompt sections generated from its settings. Never write it.
- HTML comments are the owner's private notes: never policy, never read to guests.

# Danny reads it too

`search_knowledge_base` returns SOP topics (by title, values filled in, without "Not live yet") alongside KB topics, and Danny's prompt lists the SOP titles. Keep each topic focused and its title clear.

# What the checks enforce

- No typed values (money, percentages, counts, times, dates) in the text, outside "Not live yet" and `allow_literals`.
- Every placeholder resolves; every configured setting is shown by exactly one topic.
- Every hotel prompt section and KB file sits in a topic folder.
- "Linked files" matches what the topic links to.
- Each topic is in step (its `synced` fingerprint matches the folder's files).

# Changing it

1. Find the topic (`stack_read_hotel` lists them) and read it with `stack_show_topic`: the owner's words, what's waiting, its linked files, and what reaches Danny now vs after a phone sync.
2. Follow the links: the setting (`stack_explain_config`, schema from `stack_list_config_types`), the facts, the prompt and KB files (`read_file`).
3. Work out the change there first (a fact, a setting, a prompt or KB file), then the new topic text with placeholders. Something new that guests will ask about by name (a new amenity, service or policy, such as a sauna or bike rental) gets its own topic. A detail of something an existing topic covers (a new pet rule) goes in that topic. Other topics mention it in words ("see Sauna").
4. Show the owner the new text (values filled in) and the effect on guests; `ask_user` to confirm.
5. If new code is needed: the planner's spec, the coder part by part, the reviewer, then `apply_code_change` once approved (skills `backend-change`, `new-config-field`), then `run_checks`. Until it's live, the sentences it needs go under "Not live yet".
6. Delegate the edits: the sop editor for the topic (`{kind: sop, target: <topic id>}`; a new id makes the folder), plus the settings, prompt and KB editors for what the plan needs (new prompt or KB files are targeted `<topic>/<id>`). When they're all `ready`, `apply_change` once. If a topic's prompt or KB file changes but not its text, the sop editor confirms the topic.
7. `run_checks`, then show the topic from `stack_show_topic` and say whether it needs a phone sync (a new or renamed topic changes Danny's topic list, so it does). If it does, tell the owner what is live now and what reaches phone calls only after the update, then ask with `ask_user` whether to update the phone agent now. Call `sync_phone_agent` only after they say yes.

Removing a policy → edit the topic's text and remove the setting (`unset_setting`), prompt or KB it fed (`delete` with `prompt/<id>` or `kb/<id>`) in the same change. `{kind: delete, target: sop/<topic>}` (the sop editor) removes the whole folder.
