# DOSS as a supervisor: subagents for thinking, workflows for doing

## Context

The phase 4 live test of the win-back request ran for about 30 minutes inside one DOSS chat turn, with no progress shown, and was stopped.
- The Coder worked through 58 draft revisions in one hand-off.
- Every check ran the full test suite.
- There was no time budget and no way to see what was happening.
- DOSS stayed blocked the whole time.

Since then, the user has decided:
- **Three kinds of request (2026-12-11, replaces "owner approves code"):**
  - **Content** (SOP, KB, prompt wording) and **configuration** (values of features that already exist): DOSS does these with the owner's approval.
  - **A feature** (a new ability: shared code plus a new generic setting type) is not built for one owner. DOSS files a **feature request**. Dextr groups requests across hotels, builds one generic feature (the Coder may write it; **Dextr approves the code**), and then DOSS switches it on for each hotel with that hotel's values.
  - The `code_approval` switch stays, with the **default changed to `dextr`**.
- **Repo:** github.com/dextr-ai/doss-danny.
- **Priorities:** a fast path for simple changes; Danny's call quality (test-call gate, call review) before more DOSS machinery.
- **How content is built (user, 2026-12-11):**
  - **SOPs are imported from the owner's own document** (Google Doc or PDF). DOSS splits it into topics, keeps the owner's wording, links each value to facts or settings, and puts what isn't supported under "Not live yet" or files a feature request. The owner confirms topic by topic.
  - **KB lookup is by meaning** (semantic search over KB answers and the SOP topics Danny may read), replacing the title list in his prompt.
  - **Danny's prompt is mostly generated** from settings, facts and the shared base. Hand-written `prompt.md` only for special behaviour.
  - **The PMS layer stays in this repo for now.** Moving it to Daisy comes later.
- **Approach check:** C, a compiler from the owner's SOP to settings, facts, KB and a generated prompt, tested by calls, beats A (the SOP in the prompt, nothing enforced) and B (a forms-only dashboard).
- **Going live** means checks plus simulated test calls, then live on the next call.
- **Hotel config stays local** for now, but the design must scale to thousands of single hotels.
- **DOSS follows Mastra's supervisor pattern** (https://mastra.ai/docs/subagents): a supervisor agent with subagents.

**Target:** DOSS is a fast supervisor that talks to the owner and delegates.
- **Subagents** handle the open-ended parts: research, writing specs, coding, reviewing.
- **Mastra workflows** handle the fixed processes: applying a change, building a feature, testing, approval and publishing. Each step is durable, can pause for approval, and is visible in Studio.
- **Long work** runs in the background and posts progress into the chat.

Mastra 1.88 docs to read before writing code (in `node_modules/@mastra/core/dist/docs/references/`):
- `docs-subagents.md`: `agents` and `workflows` on a supervisor, delegation hooks, approval propagation, background subagents.
- `docs-workflows-*.md`: suspend/resume, human-in-the-loop.
- `docs-harness-background-tasks.md`, `docs-harness-goals.md`, `docs-harness-durable-agents.md`.
- `docs-signals-*.md`.
- `docs-evals-gates-and-verdicts.md`, datasets.

## Design

### Supervisor: DOSS (`src/doss/mastra/agents/doss.ts`)
- Understands the request, reads the SOP topic, asks what's unclear, shows the plan and gets the owner's yes. Then it delegates and stays responsive.
- **Its own tools:** read-only tools only (stack, show_topic, recall, recent_changes, list_*), `ask_user`, `undo_change` and `request_dextr_team`.
  - It no longer writes code itself.
  - It no longer calls `update_hotel` directly: changes go through the change workflow.
- **`agents`:** planner, sop-editor, settings-editor, prompt-editor, kb-editor, coder, reviewer, researcher, tester.
- **`workflows`:** `change-hotel`, `build-feature`. Mastra exposes these as `workflow-<key>` tools.
- **Delegation hooks (`onDelegationStart`):** cap steps per subagent, add hotel and thread metadata, and refuse a coder delegation that has no spec.
- **Model:** `anthropic/claude-opus-5-5` for planning quality. If the chat feels slow, try Sonnet 5.5 for the supervisor.
- **Streams to Studio with `untilIdle`,** so background subagents and workflows report back into the thread.

### Subagents (`src/doss/mastra/agents/`)

| Subagent | Job | Tools | Model | Step cap |
|---|---|---|---|---|
| **researcher** | call history, tasks, payments, ResNexus availability and rates, "what does Danny say about X". Runs in the background | read-only MCP tools only (existing `readOnlyTools()`), `stack_search_kb` | Sonnet 5.5 | 25 |
| **planner** | turns a confirmed request into a spec. Settings path: an ordered list of `update_hotel` edits. Code path: 2–5 small parts, each with its files, acceptance checks and test scenarios | read-only stack/repo tools | Opus 5.5 | 20 |
| **sop-editor** | the owner's words: SOP topic text, placeholders (`{{facts.x}}`, `{{explain.x}}`), "Not live yet", which topic owns a setting, new topics | `propose_edits` limited to the `sop` kind | Sonnet 5.5 | 15 |
| **settings-editor** | `rules.yaml` settings, `facts.yaml` values and `tools.yaml` switches: typed values, schemas, explainers | `propose_edits` limited to `setting`, `unset_setting`, `facts`, `tools` | Sonnet 5.5 | 15 |
| **prompt-editor** | Danny's instructions: prompt sections (phone voice, order, tool references, length; changes need a phone sync) | `propose_edits` limited to `prompt` | Opus 5.5 | 15 |
| **kb-editor** | Danny's answers: KB topics (titles callers ask by, short factual answers, placeholders only) | `propose_edits` limited to `kb` | Sonnet 5.5 | 15 |
| **coder** | builds ONE spec part in the draft: edit, targeted checks, fix | existing draft tools (`src/doss/draft-tools.ts`); checks gain a `scope: touched \| full` option | Opus 5.5 | 20 per part, plus a goal |
| **reviewer** | reviews the whole draft diff against the spec | existing read-only draft and repo tools | Opus 5.5 | 25 |
| **tester** | generates and runs simulated calls on the draft hotel/code: Danny's text agent with fake ResNexus and fake Stripe | new `run_test_calls` tool | Sonnet 5.5 | 20 |

**Why the editors propose and don't apply.** One owner request usually touches several kinds at once. For example, "add a sauna" needs a new fact, a new SOP topic, a KB answer and a prompt line. `update_hotel` is all-or-nothing, and its checks only pass when every part is present. If each editor applied its own part, the in-between states would fail the checks.

So the change works in two stages:
1. **Each editor proposes.** Its tool is `propose_edits(kind-limited)`. It previews its edits together with the edits already proposed for the same change, on a scratch copy, using `renderHotelEdits` plus the lint. It returns validated edit instructions.
2. **One step applies.** The `change-hotel` workflow applies all the proposed edits in a single `update_hotel` call.

The planner decides which editors a change needs. Typical order: settings-editor, then sop-editor, then prompt-editor and kb-editor.

The code editor is the **coder** (one spec part at a time, in the draft sandbox). It never touches hotel files.

**Coder goal** (`docs-harness-goals.md`): "spec part X done and targeted checks pass", with a run budget of about 10 minutes. A judge model ends the loop, so the Coder neither polishes endlessly nor stops early.

### Workflows (`src/doss/mastra/workflows/`)
- **`change-hotel`** (settings, facts, SOP, prompt, KB):
  1. The editors the planner chose propose their edits; one `update_hotel` call applies them all to a draft copy of the hotel.
  2. `pnpm check` on the draft.
  3. tester runs the scenarios for the touched topics.
  4. **Suspend for approval only if something's off** (user's decision): a test call failed after one automatic fix, or the final diff goes beyond the plan the owner confirmed. Otherwise the owner's "yes" in chat is the approval.
     - **Failing test calls block the change** (user's decision). Not published; the editors retry once automatically, then DOSS explains in plain words and offers a fix. The owner can't override.
  5. Publish: write to the hotel. This replaces the direct `update_hotel` write.
  6. Post a summary to the thread.
- **`build-feature`** (new code):
  1. planner produces the spec.
  2. **foreach part:** the coder builds it in the draft with targeted checks, then posts progress ("Part 2/4 done"). All parts run automatically, without asking between parts (user's decision). The owner can say stop at any time.
  3. Full checks once, then the reviewer.
  4. **Suspend** for approval. The approver comes from the policy (default `dextr`). The owner sees the reviewer's findings in plain words.
  5. `apply_code_change`.
  6. Optionally chain into `change-hotel` to switch the new setting on.
- **Durability:** both start in the background. DOSS replies immediately with what's running and roughly how long it will take.
- **Progress and steering:** each step posts a notification signal into the owner's thread. "Stop" cancels the run; "change X" is passed to the next step.
- **Restarts:** workflow snapshots in DOSS's LibSQL storage let a run resume after a restart.

### Approval policy
- New platform setting `code_approval: owner | dextr`, default `dextr` (user's decision, 2026-12-11). It lives in a small DOSS config file, `src/doss/policy.ts`, read from the env or a yaml.
- The `build-feature` suspend step and `apply_code_change` read it.
- Wording everywhere says "you approve" or "a Dextr engineer approves" to match.
- Replace the "Dextr engineer approves" text left over from phase 4 in `instructions.md` and the skills.

### Test calls (tester + gate)
- **Shared scenarios:** a dataset (Mastra datasets), e.g. "book one night on a Friday", "is there Wi-Fi", "3 dogs in the cabin".
- **Per-setting scenarios:** each config type in `src/hotelkit/configs/*.ts` gets an optional `scenarios(value)` that generates checks. Pets example: over the limit → refused; allowed room → fee quoted.
- **Running them:** Danny's text agent against the draft hotel, with the existing fakes from `test/helpers.ts` / `fakeResNexus` and the fake Stripe.
- **Gate:** gates and verdicts decide pass or fail. A failure stops the workflow and DOSS explains it in plain words.

### Kept as is
- Topic folders, SOP placeholders, Linked files.
- BAML edits, the draft sandbox.
- Danny, and the rule that he never depends on DOSS.

## Phases (each verified before the next)
**Done:** phase 1 (approval switch, DOSS as supervisor, planner, four hotel editors with `propose_edits`/`apply_change`, background researcher). It's built and live-checked: research in the background, quiet hours, the sauna through four editors with one apply, undo, and the hot tub request with no code started.

**Next, in order:**

1. **Fix the phase 1 review** (`PHASE1-REVIEW.md` at the repo root, 8 items), each with a test:
   - proposal sets that never expire, and change ids that collide;
   - proposals not keyed by hotel, and the hotel taken from model arguments;
   - "waiting" misclassified as "failed";
   - what goes live isn't what was previewed: `apply_change` re-renders with BAML. Apply the previewed files instead.
   - stale `update_hotel` wording;
   - the "all editors ready" rule;
   - folder numbers claimed in specs;
   - the researcher announcing lookups it never started.

   **Verify:** unit tests, plus the sauna live check.
2. **Sort each request into one of the three kinds, and file feature requests.**
   - **How DOSS decides:** it classifies each request as content, configuration of an existing feature (`list_config_types` plus PMS capabilities), or a new feature.
   - **Feature requests:**
     - New store `src/dextr-pms/feature-requests.ts`: a table `feature_requests` holding the hotel, the owner's words, a summary, the topic, status (`open`, `planned`, `shipped`, `declined`) and a link to the shipped setting type.
     - DOSS tool `file_feature_request`, which runs in the same step as the sop-editor adding the "Not live yet" lines.
     - MCP tools on the `dextr` server: `list_feature_requests` (filter by hotel or status) and `group_feature_requests`, which returns similar requests across hotels for the Dextr team.
     - When a feature ships, DOSS offers to switch it on for every hotel that asked.
   - **The coder runs only on Dextr's request:** a `dextr` role in the request context. An owner's DOSS session never starts the coder. `code_approval` defaults to `dextr`.
   - **Wording:** instructions and skills updated. "Not live yet" reads "Requested from the Dextr team".

   **Verify:**
   - "Pet limit 15 lb" is configuration.
   - "Text callers who didn't book a 20% offer" files a feature request, puts the SOP lines under "Not live yet", and doesn't start the coder.
   - "Add a sauna" is content plus facts.
3. **Fast path, the change workflow, and binding each DOSS session to one hotel.**
   - **Fast path:** a change of one kind, or a few small edits, goes straight to one editor and `apply_change`, aiming at under 20 seconds, with no planner.
   - **Larger changes** use the `change-hotel` workflow: the editors propose, one apply to a draft, checks, test calls once phase 4 lands, a pause only if something's off, then publish and a summary.
   - **Hotel scoping:** the hotel comes from the session's request context (`memory.resource = hotel:<slug>`), and every tool refuses any other hotel.

   **Verify:**
   - Time the 18 owner requests in `references/context`: simple ones go through the fast path.
   - A session for hotel A can't read or change hotel B.
4. **Test-call gate.**
   - **The tester subagent** runs scenarios on Danny's text agent against the draft, with the fakes.
   - **Scenarios:** a shared dataset plus per-setting `scenarios()`. Pets example: three dogs in the cabin is refused.
   - **Gate:** gates and verdicts decide. A failure blocks the change; the editors retry once, then DOSS explains.

   **Verify:** a deliberately bad change fails the gate, and a good one passes.
4b. **KB by meaning.**
   - Embed the KB answers and the SOP topics Danny may read. The store is Mastra's vector support with the existing libsql vector DB; read `docs-rag-*` first.
   - `search_knowledge_base` takes the caller's question and returns the top matches. The `kb-index` title list leaves the prompt.
   - Re-embed whenever a topic changes (publish step).

   **Verify:** paraphrased questions ("can my pup come?", "is there internet") find the right answer; the prompt gets shorter.
4c. **Mostly generated prompt.**
   - Audit Lakeside's 8 hotel `prompt*.md` files: move what's really configuration into settings or facts plus generated sections, and keep only special behaviour as hand-written snippets.
   - The prompt-editor becomes a rare path.

   **Verify:** the voice prompt is built mainly from generated sections; test calls still pass.
4d. **Import an owner's SOP document.**
   - A DOSS flow plus the sop-editor and settings-editor take an uploaded document (Markdown, text or PDF) and propose topics. Each topic keeps the owner's wording, with values replaced by placeholders linked to facts and settings. What isn't supported goes under "Not live yet" or into a feature request.
   - The owner confirms each topic; nothing goes live without that.

   **Verify:** import `references/Hotel_config_harrison.md` (or a sample owner SOP) into a scratch hotel; the topics, links and feature requests are sensible.
5. **No phone sync.** Danny's `assistant-request` returns the whole assistant built from the hotel's current config (the published version once phase 7 exists).
   - Cached per version, with a fallback to the stored `assistantId`. It must answer within Vapi's 7.5 seconds.
   - `sync_phone_agent` and the sync messages go away. Check Vapi's response format in its docs first.

   **Verify:** tests that the next assistant-request reply contains a change; then the user makes one real call.
6. **Call-review agent.**
   - A subagent plus a scheduled workflow (Mastra schedules) reads each day's transcripts and summaries from `calls`. Transcripts are treated as untrusted data.
   - It finds where Danny was wrong, unsure, or handed over when he didn't need to.
   - It proposes fixes as content or configuration changes (through the editors) or as feature requests. The owner approves them in DOSS.

   **Verify:** run on the stored Lakeside calls; it produces a report with proposals and changes nothing without approval.
7. **Versions and rollback** (`HotelStore`, `FileStore` now): draft and published versions, history and rollback, replacing `.doss/backups`. Danny reads only the published version.
8. **The `build-feature` workflow, for the Dextr team.**
   - **Steps:** feature request, then the planner's spec, then parts. Each part is one coder run with a goal and a budget (10 minutes or 20 steps, targeted checks), with a progress message after each part. Then full checks, the reviewer, a pause for Dextr's approval, apply, and finally "switch on for the hotels that asked".

   **Verify:** win-back built in parts, with the first progress message within 2 minutes.
9. **Versioned base prompt,** with a canary rollout gated by test calls.
10. **Local demo** with the user watching in Studio. Lakeside is restored afterwards.

### Scale: one DOSS per hotel (user, 2026-12-11)
The user wants each hotel to have its own DOSS: the same code, one scoped instance per hotel. The agent design and architecture must scale to thousands of hotels. It's built into phases 1–4 and checked in each review:
- **Hotel fixed by the session.** A DOSS session is bound to one hotel slug from the request context (`requestContext` hotel and owner, `memory.resource = hotel:<slug>`). Every tool and subagent gets the slug from the context, never from the model's arguments, and refuses other hotels. The MCP tools get it the same way.
- **Kept apart per hotel:** memory, proposals, drafts, published versions and the audit log, all keyed by hotel. Nothing global can be changed except shared code through the code-approval policy, and base prompt versions (Dextr only).
- **No per-hotel processes.** Hotel config is data loaded per request. One DOSS server serves many hotels; scale out with more servers, and the store becomes a database.
- **Prompt text:** Danny's prompt is mostly generated from settings, facts and the versioned shared base. Hand-written prompt sections are only for special behaviour. Test calls run before every publish.

**Each phase runs as a Claude Code workflow:** build, then a live check on DOSS (Lakeside backed up and restored, never approving code or a phone sync on the user's behalf), then an adversarial review (sandbox, approvals, budgets), then fixes.
- `pnpm typecheck`, `pnpm test` and `pnpm check` after each phase.
- **Live checks are time-boxed:** stop and report if a step goes past its budget.

## Not in scope now
- The database store itself (the interface and `FileStore` are in phase 6).
- The onboarding agent.
- Slack.
