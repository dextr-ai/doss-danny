# Phase 1 review: open items (fix these first)

Phase 1 (approval switch, supervisor DOSS, planner, four hotel editors with propose_edits/apply_change, background researcher) is built, and typecheck, 248 tests and `pnpm check` pass. All four live checks passed: bikes research ran in the background; quiet hours, the sauna (4 editors, 1 atomic apply) and undo worked; the hot tub request did not code without approval. An adversarial review then found the items below. None are fixed yet.

### 1. `src/doss/proposals.ts`

**Problem:** Proposal sets are never discarded unless apply_change succeeds, and an editor can't withdraw its proposal (propose_edits needs at least one edit). If the owner changes their mind, or a refused change is dropped, the set stays in .doss/proposals/<change_id>.json. The planner's change ids are predictable (<hotel>-<short-words>), so a later request with the same id merges the old edits into the new change. apply_change then applies them too. Probe: withProposal(old set with an abandoned prompt-editor edit, same id, settings-editor) gives allEdits = ["new", "old abandoned idea"].

**Fix:** Add a DOSS tool discard_change(change_id) that calls removeProposalSet, and tell DOSS in instructions.md to use it when the owner drops or changes a request. Let propose_edits accept edits: [] to withdraw that editor's proposal. Have the planner add a unique suffix to change ids (date or short random). Optionally make apply_change refuse a set with a proposal older than a few hours unless it is re-proposed.

### 2. `src/doss/proposals.ts`

**Problem:** sortErrors only reports an error as 'waiting' while the editor that can fix it hasn't proposed yet. Once that editor has proposed, the error counts as a failure of the current editor, which can't fix it, and its proposal is not saved. Common case: the plan's order is settings, then SOP, then prompt/KB. The sop-editor proposes for topic A. Then the prompt-editor edits a prompt file in topic B, which the sop-editor didn't confirm. The lint error 'changed since DOSS last confirmed' belongs to the sop-editor, but the prompt-editor gets 'failed', its edit is thrown away, and it retries up to 3 times for nothing. Confirmed: sortErrors(['…: changed since DOSS last confirmed it'], 'prompt-editor', ['sop-editor','prompt-editor']) returns it under failures.

**Fix:** Any error whose fixedBy(error) is a different editor should be 'waiting' (or 'needs <editor>'), and the proposal saved, whether or not that editor has proposed. Only errors fixedBy this editor, or fixed by nobody, should be failures. waitingFor already names the editor, so DOSS can re-delegate the sop-editor with confirm: [topic]. Add a unit test for this order (sop proposed first, then a prompt edit in another topic).

### 3. `src/doss/proposals.ts`

**Problem:** What goes live is not what was previewed. apply_change calls update_hotel, which runs renderHotelEdits (the BAML model) again for every edit, and on a lint refusal runs it once more with feedback added. The text written to hotels/ can differ from the diff the editors checked against the owner's request. The lint still runs, but meaning can drift. Every change also pays for all its model edits twice, and previews re-render the whole set each time an editor proposes.

**Fix:** Save the rendered result in the proposal set: path, content, and a hash of each hotel file it was rendered from (previewChange already returns them). apply_change then writes exactly those files through applyHotelChanges (the same backup, lint and put-back, so still all or nothing). It should re-render only if a source hash no longer matches the hotel. If this waits for the phase 2 change-hotel workflow, note it in the plan, because phase 2's publish step depends on it.

### 4. `src/doss/proposals.ts`

**Problem:** The plan's 'Scale: one DOSS per hotel' section asks for proposals keyed by hotel and the hotel slug taken from the request context, never from model arguments, and says each phase's review checks this. Phase 1 stores proposals at .doss/proposals/<change_id>.json for every hotel and takes hotel from the propose_edits arguments. Two hotels using a common id like 'pet-fee' collide. The refusal message also tells one hotel the other hotel's slug ('Change X is for <other-hotel>'). Nothing in src reads requestContext for the hotel.

**Fix:** Key the file by hotel: join(root, '.doss', 'proposals', hotel, `${id}.json`), with readProposalSet, writeProposalSet and removeProposalSet taking the hotel. apply_change takes the hotel as well, or from context. Where requestContext has a hotel (ctx.requestContext?.get('hotel')), use it and refuse a different hotel argument. Drop the 'is for <hotel>' message, since collisions can no longer happen.

### 5. `src/doss/tools.ts`

**Problem:** Leftover wording points DOSS at a tool it no longer has. apply_code_change's refusal for a non-hotel.yaml file in an existing hotel says 'change it with update_hotel, which keeps the SOP and the agents in step'. The file header comment still says 'DOSS changes hotel config, prompt sections, KB and backend code directly in the local repo'. Smaller ones: the lint messages in src/hotelkit/sop.ts ('DOSS confirms each topic with update_hotel', 'DOSS rewrites it on every update_hotel') are what the editors read.

**Fix:** Change the refusal to 'have the hotel editors propose it, then apply_change'. Rewrite the header comment: DOSS reads and delegates, hotel files change only through apply_change → update_hotel, and code only through approved drafts. In sop.ts, word the messages as 'a hotel change confirms/rewrites it' (or 'the sop-editor confirms it'), and leave the matching fixedBy patterns ('not put into effect yet', 'changed since DOSS last confirmed') unchanged, or update both together.

### 6. `src/doss/instructions.md`

**Problem:** Live B2/sauna: the rule 'When every editor reports ready, call apply_change' doesn't fit editors running in parallel. An editor's 'waiting' status is stale as soon as the editor it waited for proposes. In the sauna run the prompt-editor reported 'waiting for sop-editor' and DOSS applied anyway, which was right but against its instructions. A more literal run would re-delegate the prompt-editor for nothing.

**Fix:** Reword step 5: apply when the most recent editor's result is 'ready' (its preview covers the whole set), or when every editor named in a 'waiting_for' has proposed since. apply_change validates the whole set anyway and keeps the proposals if refused. If you want certainty without another model call, add a read-only preview_change(change_id) tool for DOSS.

### 7. `src/doss/mastra/agents/planner.ts`

**Problem:** Live B2: the planner's spec named the folder '76-sauna', but folders are numbered automatically by renderHotelEdits (nextTopicNumber), so it came out as 105-sauna. The spec claims something nobody controls, and the sop-editor had to explain the difference.

**Fix:** Add to the planner's instructions (and the sop-editor's rules): name new topics by id only (e.g. 'new topic sauna'); folder numbers are assigned automatically. Never write NN- in a spec.

### 8. `src/doss/instructions.md`

**Problem:** Live A: while the background researcher ran, DOSS's first turn said 'I'm also checking what Danny currently tells callers' but made no tool call for it. It announced work it never started. The final answer only covered this because the researcher happened to.

**Fix:** In the agent-researcher bullet, add: while a background task runs, tell the owner only what you have actually started. If you also want to check something, call the tool in that turn, or include it in the researcher's prompt.

