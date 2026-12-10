---
name: knowledge-base
description: Add or edit knowledge base topics, update facts, or answer "what does our AI say about X?".
---

# Knowledge base topics

KB answers live in the SOP topic they belong to: `hotels/<slug>/topics/NN-<topic>/kb.md` (id = the topic's id) or `kb-<id>.md`. Danny sees the list of titles and reads an answer with `search_knowledge_base`.

```markdown
---
id: parking
title: Parking
editable: true
depends_on: [facts.parking.spaces_per_unit, facts.parking.ev_charging]
allow_literals: []
---
# Parking

Each unit has {{facts.parking.spaces_per_unit}} parking spaces next to the door. EV charging: {{facts.parking.ev_charging}}.
```

- `title` is what Danny searches by: make it what a guest would ask about.
- Values go in facts.yaml (or come from rules.yaml as `{{rules.path}}`), never typed into the text.
- Keep answers short and speakable. If a rule's numbers vary by room, say so and point Danny to the tool (e.g. `get_rooms_info`) instead of copying numbers.
- After adding a topic, the voice prompt's topic list changes: it reaches the phone agent after `sync_phone_agent` (approved by a person).

# Comes from the SOP

Every hotel KB answer sits in an SOP topic's folder (skill `sop`), and the topic's "Linked files" lists it. A new one names its topic: `{kind: kb, target: <topic>/<id>}` (e.g. `amenities/sauna`); an existing one is targeted by its id. When an owner adds or changes what guests should be told, the SOP topic and the KB answer change together in one change: the kb editor proposes the answer, the sop editor the topic's text (or confirms it), then `apply_change`. A value the answer needs that doesn't exist yet goes in facts.yaml (the settings editor) in the same change, never typed.

# Facts

`facts.yaml` is a nested mapping. Referencing a fact that doesn't exist fails validation. Built-ins: `{{facts.agent_name}}`, `{{facts.hotel_name}}`, `{{facts.timezone}}`.

# "What does our AI say about X?"

`stack_read_hotel` lists the topics; `stack_show_topic` gives one with its files. Answer from the SOP, prompt, KB and rules, quoting the relevant line. If nothing covers X, say so and offer to add a topic. `stack_preview_prompt` shows Danny's full compiled prompt.

# Questions about calls

`dextr_call_insights` for counts, intents, bookings, revenue and "did anyone ask about X"; `dextr_get_call` to quote a transcript. Use call evidence when proposing a change ("3 callers last week asked about EV charging and Danny didn't know").
