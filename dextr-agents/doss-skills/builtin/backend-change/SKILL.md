---
name: backend-change
description: Build new behaviour in code when an owner's request (usually an SOP change) needs something no setting, prompt or KB can do. The planner writes a spec, the coder builds it part by part in a draft, the reviewer reviews it, then it's applied with approval.
---

# New behaviour in code

Use when a request needs behaviour the config can't express: a new kind of setting, a change to how Danny's tools search, price or book, a new PMS call, a Dextr PMS feature, a bug fix.

## The flow

1. **Find out what's really needed.** Read the SOP topic and its linked files (`stack_show_topic`), the code you'd touch (`read_file`, `search_files`) and its tests. Check `stack_list_capabilities`. When the PMS's behaviour matters, probe it with the read-only `resnexus_*` tools rather than assuming (e.g. does availability drop rooms too small for the party?).
2. **Ask the owner** for every value and choice the code or config will need, in plain words. Don't invent prices, limits or rules.
3. **Plan it with the planner** (`agent-planner`): the request, the owner's values and choices, the hotel. It returns a spec of 2-5 small parts (files, acceptance checks, test scenarios), preferring a reusable setting type (skill `new-config-field`) over a one-hotel special case, with calculations in pure functions in `src/hotelkit/rules.ts`. Show the owner the plan in plain words and get their yes.
4. **Delegate one part at a time to the coder** (`agent-coder`). You don't write code yourself. Each prompt has a `Spec:` section with that one part (pass the planner's spec on with `contextFromRefs`, or copy the part), the owner's values, the hotel, and the `draft_id` from the first part for every later one. A coder prompt without a spec is refused. It works in a draft (a private, sandboxed copy of the repo: nothing is live), iterates until typecheck, tests and the hotel linter pass, and returns the draft id, the files, the check results and the settings the hotel will need.
5. **Always review it** once every part is built, with the reviewer (`agent-reviewer`): the draft id, the spec and the owner's request in their words. If the verdict isn't "ready", send the findings to the coder with the same `draft_id`, then review again. Use `read_draft_file` if you need to see a file as drafted.
6. **Tell the owner what changes and what the review found**, in plain words (the reviewer's "For the owner" lines, and any finding that changes what guests get), then `apply_code_change` with `draft_id`. Your instructions say who approves code: tell the owner in those words. If the repo changed meanwhile it's refused: have the coder start a new draft.
7. **`run_checks`** in the repo. If something's wrong, have the coder fix it in a new draft (then the reviewer again), or `undo_code_change` (approved).
8. **Put it into effect for the hotel** with one hotel change: the editors propose the new setting, facts, prompt and KB it needs, and the SOP topic with the sentences that waited under "Not live yet" moved into the text with placeholders (`{{explain.<setting>}}`, `{{facts.x}}`); then `apply_change` (skill `sop`). If `phone_agent` says it needs a sync, tell the owner what is live now and what reaches phone calls only after the update, then ask with `ask_user` whether to update the phone agent now. Call `sync_phone_agent` only after they say yes.

`discard_draft` if the owner changes their mind. Drafts older than a day are cleaned up.

## Map of the code

- `src/danny/tools.ts`: Danny's tools. Each has `requires_pms`, `description`, a zod `schema` and `run(ctx, args)`. Tool results are plain data Danny speaks from.
- `src/hotelkit/configs/`: setting types (one module each) and `index.ts` (registry + `RulesSchema`).
- `src/hotelkit/rules.ts`: pure policy calculations. `src/hotelkit/sop.ts`, `prompt.ts`, `lint.ts`, `load.ts`: SOP, prompt compiler, linter, loader.
- `src/pms/resnexus.ts`: ResNexus client. `pms/resnexus/capabilities.yaml`: who provides each capability.
- `src/dextr-pms/store.ts`: Dextr PMS records (orders, charges, booking ledger).
- `src/mcp/`: the MCP servers you read the stack through. `test/*.test.ts`: vitest (`test/helpers.ts` has `freshDb`).

Principles (Dextr): simple over clever; pure functions with I/O at the edges; one-way data flow; no needless abstraction; short comments that say what, not how.

The coder follows these too, and the reviewer checks them. Not allowed (escalate to the Dextr team): new npm dependencies (package.json), secrets/.env, data/, hotels/_base, deleting tests to make checks pass.

## Worked example: "offer families both a queen + cot and a two-queens room"

Request: if a guest asks for a room for 1–2 adults and a child, offer both the 1 queen room with a cot and the 2 queens room.

- **Why it needs code:** ResNexus availability drops room types too small for the party (probed: a room that sleeps 2 with no children vanishes for 2 adults + 1 child). So "room + cot" can't come from a prompt line: the search has to leave the cot child out of the party for that room, and booking has to record the cot. And "offer both" should come from the tool's result, not hope.
- **Ask the owner:** which room types are each option (from `resnexus_get_room_types`; it could be more than one room type, or more than one room); the cot's price (per night or per stay), how many cots there are, the child age limit; whether their ResNexus room capacity already counts the cot (then no capacity trick is needed); what to do if one option is sold out (usually: offer the other).
- **The spec:** a reusable setting type `party_offers` (rules: party pattern → options of room types + optional extra) in `src/hotelkit/configs/`; the cot as a Dextr PMS catalog extra that adds capacity for a child; `check_availability` returns the matching options as recommended (searching without the cot child where the cot applies), with whichever are available; `create_reservation` books with the cot noted and recorded as an order; tests for matching, sold-out, and the cot capacity rule.
- **Then:** planner spec → coder, part by part → green → reviewer → owner told → approve → one hotel change (the editors, then `apply_change`) with a new SOP topic `families` (the folder `topics/NN-families/` is made for you, showing `{{explain.party_offers}}`), the `party_offers` setting, the cot in the catalog, and a new prompt section `families/families` telling Danny to present both options.
