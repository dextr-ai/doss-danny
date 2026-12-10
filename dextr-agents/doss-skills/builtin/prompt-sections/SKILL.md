---
name: prompt-sections
description: Add or edit a system prompt section for a hotel's agents (how Danny talks or handles a situation).
---

# Prompt sections

Danny's system prompt is assembled from sections, sorted by `order`:

- 10-59: locked base sections in `hotels/_base/prompt/` (identity, caller notes, style, phone speaking, tools first, your job, new reservation). Read them with `read_file` so you don't contradict them. They're shared by every hotel: change one only when the change is right for all hotels, as code (a planner spec, then the coder drafts the `hotels/_base/prompt/...` file, keeping `editable: false`, the reviewer reviews it, then `apply_code_change`, approved by the code approver your instructions name). For one hotel, add a hotel section instead.
- 60-69: the hotel's own sections, each in the SOP topic it belongs to: `hotels/<slug>/topics/NN-<topic>/prompt.md` or `prompt-<id>.md`.
- 70+: generated from rules.yaml (escalation, events) and the KB topic list. Don't write these by hand: change rules.yaml or the KB instead.

A hotel section file is `topics/NN-<topic>/prompt.md` (id = the topic's id) or `prompt-<id>.md` (id = kebab-case, matching the frontmatter id); `order` in the frontmatter places it in the prompt:

```markdown
---
id: early-checkin
editable: true
used_by: [voice, text]        # which agents include it
order: 66
depends_on: [facts.checkin.early_checkin_from, facts.checkin.early_checkin_fee, tool.take_message]
allow_literals: []            # numbers allowed in the text; normally empty
---
# Early check-in

- Early check-in from {{facts.checkin.early_checkin_from}} costs ${{facts.checkin.early_checkin_fee}}, depending on availability.
- You can't approve it yourself: call take_message so the manager can confirm.
```

The prompt editor changes a section (`{kind: prompt, target: <id>, instruction}`), and `apply_change` applies it with the rest of the change. A new section names its topic: `target: <topic>/<id>` (e.g. `arrival-and-departure/early-checkin`); it can't be made without one. Base sections can't be changed this way. Every hotel prompt section sits in an SOP topic's folder and is listed in its "Linked files", so add or change sections together with the SOP topic in one change (the sop editor updates the topic's text or confirms it). Rules the linter enforces (the editors' previews and `apply_change` report them):
- `depends_on` lists exactly the facts, rules and tools the text uses.
- No numbers or amounts typed into the text: add them to facts.yaml (the settings editor) in the same change (or use a rule) and reference them.
- Every tool the text mentions must be on in tools.yaml for each channel in `used_by`.

Write like the base sections: short bullets, plain verbs, tell Danny what to do and which tool to call. Keep one topic per section.
