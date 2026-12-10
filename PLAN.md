# DOSS as a supervisor: subagents for thinking, workflows for doing

## Context

The phase 4 live test of the win-back request ran for about 30 minutes inside one DOSS chat turn, with no progress shown, and was stopped.
- The Coder worked through 58 draft revisions in one hand-off.
- Every check ran the full test suite.
- There was no time budget and no way to see what was happening.
- DOSS stayed blocked the whole time.

Since then, the user has decided:
- **The owner approves code for now; Dextr will later.** So the approver is a switch.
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
  4. **Suspend** for approval. The approver comes from the policy: owner now, Dextr later. The owner sees the reviewer's findings in plain words.
  5. `apply_code_change`.
  6. Optionally chain into `change-hotel` to switch the new setting on.
- **Durability:** both start in the background. DOSS replies immediately with what's running and roughly how long it will take.
- **Progress and steering:** each step posts a notification signal into the owner's thread. "Stop" cancels the run; "change X" is passed to the next step.
- **Restarts:** workflow snapshots in DOSS's LibSQL storage let a run resume after a restart.

### Approval policy
- New platform setting `code_approval: owner | dextr`, default `owner` (user's decision). It lives in a small DOSS config file, `src/doss/policy.ts`, read from the env or a yaml.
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
1. **Approval policy plus supervisor wiring.**
   - Add `policy.ts`.
   - Planner plus the four hotel editors (sop, settings, prompt, kb) with `propose_edits`, and one apply step.
   - Researcher in the background (Studio `untilIdle`).
   - Fix the leftover wording.
   - DOSS's tools trimmed to read-only plus delegation.
   - Verify: unit tests for tool scoping; a live "Has anyone asked about bikes?" in Studio runs in the background.
2. **`change-hotel` workflow** with suspend for approval and publish. DOSS uses it for every settings change.
   - Verify live: "pet limit 15 lb" pauses for approval, then publishes; undo still works.
3. **`build-feature` workflow:** parts, coder goal and budget, targeted checks, progress signals, reviewer, suspend, apply.
   - Verify live: the win-back request completes in parts with visible progress and stops at approval (declined in the test).
   - Target: each part ≤ 10 minutes, first progress within 2 minutes.
4. **Tester and the test-call gate** in both workflows.
   - Verify: a deliberately bad change (e.g. pet fee text contradicting the setting) fails the gate.
5. **Demo script** for the user to run locally in Studio. Vorflux runs in the cloud.
6. **Versions and rollback,** behind a storage interface (`src/hotelkit/store.ts`).
   - **`HotelStore`:** `readDraft`, `writeDraft`, `publish(slug)` (an immutable published version with an id and who and why), `published(slug)`, `history(slug)`, `rollback(slug, version)`.
   - **Now:** `FileStore` (local). It keeps `hotels/<slug>/` as the working draft, plus compiled published versions under `.dextr/published/<slug>/<version>/`.
   - **Later:** a database store with the same interface.
   - **Wiring:** the `change-hotel` publish step calls `publish`. Undo becomes `rollback`, replacing `.doss/backups`. Danny reads only the published version, and is still never dependent on DOSS.
   - Verify: publish, rollback and history; Danny unaffected by unpublished drafts.
7. **No phone sync:** Danny builds his assistant at call time.
   - **How:** the `assistant-request` handler (`src/danny/mastra/index.ts`) returns the whole assistant (prompt, tools, voice) built with `buildAssistant` from the hotel's published version, instead of a stored `assistantId`. Confirm the Vapi response format in Vapi's docs first. Keep the `assistantId` fallback for when the build fails.
   - **What it replaces:** `sync_phone_agent` and the sync messages. Every published change reaches the next call.
   - **Speed:** must answer within Vapi's 7.5 s, so the built assistant is cached per published version.
   - Verify: a real call after publishing reflects the change with no sync; the fallback works when the config is broken.
8. **Base prompt versions.**
   - **Storage:** the shared `_base` prompt and KB get versions (`hotels/_base/versions/<v>/` or the store).
   - **Per hotel:** each hotel pins `base_version` in `hotel.yaml`.
   - **Rollout:** a new base version goes first to the hotels marked canary. It must pass every canary hotel's test calls, then a command moves all hotels to it.
   - Verify: Lakeside on v1 while the canary is on v2; promotion.

### Scale: one DOSS per hotel (user, 2026-12-11)
The user wants each hotel to have its own DOSS: the same code, one scoped instance per hotel. The agent design and architecture must scale to thousands of hotels. It's built into phases 1–4 and checked in each review:
- **Hotel fixed by the session.** A DOSS session is bound to one hotel slug from the request context (`requestContext` hotel and owner, `memory.resource = hotel:<slug>`). Every tool and subagent gets the slug from the context, never from the model's arguments, and refuses other hotels. The MCP tools get it the same way.
- **Kept apart per hotel:** memory, proposals, drafts, published versions and the audit log, all keyed by hotel. Nothing global can be changed except shared code through the code-approval policy, and base prompt versions (Dextr only).
- **No per-hotel processes.** Hotel config is data loaded per request. One DOSS server serves many hotels; scale out with more servers, and the store becomes a database.
- **Prompt text:** owners can edit their hotel's prompt sections freely through the prompt-editor. The design stays scalable by keeping the shared base prompt versioned, every hotel value in facts and settings, and test calls in front of every publish.

**Each phase runs as a Claude Code workflow:** build, then a live check on DOSS (Lakeside backed up and restored, never approving code or a phone sync on the user's behalf), then an adversarial review (sandbox, approvals, budgets), then fixes.
- `pnpm typecheck`, `pnpm test` and `pnpm check` after each phase.
- **Live checks are time-boxed:** stop and report if a step goes past its budget.

## Not in scope now
- The database store itself (the interface and `FileStore` are in phase 6).
- The onboarding agent.
- Slack.
