---
name: new-config-field
description: "Add a new kind of hotel setting (a setting type) end to end when an owner's SOP asks for something the code can't do yet. Module, schema, logic, tests, then SOP and config."
---

# New config type

0. The planner turns steps 2-5 into a spec of small parts; the coder (`agent-coder`) builds one part per delegation in a draft until the checks pass; then always the reviewer (`agent-reviewer`, which checks the setting is a config type DOSS can edit, with an explainer and tests), then `apply_code_change` with the `draft_id` once you've told the owner what the review found (see skill `backend-change`). The SOP and hotel files come after, through the hotel editors and `apply_change` (step 6).
1. Check it really is new: `stack_list_config_types`. A value only shown in text → facts.yaml (no code). An agent/voice setting → hotel.yaml schema.
2. Module `src/hotelkit/configs/<area>.ts` with `defineConfig({ key, title, description, perRoom, schema, explain })`:
   - `description` tells DOSS what it controls and where it's enforced.
   - `schema`: zod, absent = feature off. Per-room: `unit_groups` overrides like pets.
   - `explain(value, ctx)`: plain-language markdown for owners; `ctx.room(id)` gives room names. It's what `{{explain.<key>}}` shows in the SOP topic, so write it the way the owner would say it.
3. Register it in `src/hotelkit/configs/index.ts`: add to `CONFIG_TYPES` and to `RulesSchema`.
4. Logic as a pure function in `src/hotelkit/rules.ts`; use it from the Danny tool in `src/danny/tools.ts` (or a generated prompt section in `src/hotelkit/prompt.ts`).
5. Tests in `test/configs.test.ts` / `test/rules.test.ts`.
6. Then one hotel change: the settings editor sets it in rules.yaml and the sop editor updates the SOP topic that shows it with `{{explain.<key>}}` (exactly one topic shows each setting; move any sentences it makes live out of "Not live yet"), or `pnpm check` fails.
7. If the PMS can't do it, record that in `pms/<provider>/capabilities.yaml` (skill `pms-capabilities`).
8. `run_checks`, then show the topic from `stack_show_topic` and list `recent_changes`.
