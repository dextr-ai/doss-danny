// DOSS's subagents (src/doss/mastra/agents/): which tools each gets and how long each may run. Pure, so
// the scoping is tested without a model (test/subagents.test.ts).

export const SUBAGENT_IDS = {
  planner: 'doss-planner',
  sopEditor: 'doss-sop-editor',
  settingsEditor: 'doss-settings-editor',
  promptEditor: 'doss-prompt-editor',
  kbEditor: 'doss-kb-editor',
  coder: 'doss-coder',
  reviewer: 'doss-reviewer',
  researcher: 'doss-researcher',
} as const;

/** The most steps each subagent may take per delegation (DOSS's model can't raise them). */
export const STEP_CAPS: Record<string, number> = {
  [SUBAGENT_IDS.planner]: 20,
  [SUBAGENT_IDS.sopEditor]: 15,
  [SUBAGENT_IDS.settingsEditor]: 15,
  [SUBAGENT_IDS.promptEditor]: 15,
  [SUBAGENT_IDS.kbEditor]: 15,
  [SUBAGENT_IDS.coder]: 20, // one spec part per delegation
  [SUBAGENT_IDS.reviewer]: 25,
  [SUBAGENT_IDS.researcher]: 25,
};

/** A coder prompt carries a spec part: a "Spec:" line (or a "# Spec" heading), as the planner writes it. */
export const hasSpec = (prompt: string) => /^\s*(#{1,6}\s*)?spec\b/im.test(prompt);

export const NO_SPEC =
  'The coder builds one part of a spec at a time. Have the planner (agent-planner) write the spec first, then give the coder ONE part, with a "Spec:" section in the prompt: the part, its files, acceptance checks and test scenarios, plus the owner’s values and the draft_id to continue.';

/** DOSS's onDelegationStart hook: every delegation runs with its subagent's step cap; the coder only with a spec. */
export function delegationStart(ctx: { primitiveId: string; prompt?: string }) {
  if (ctx.primitiveId === SUBAGENT_IDS.coder && !hasSpec(ctx.prompt ?? '')) return { proceed: false, rejectionReason: NO_SPEC };
  const cap = STEP_CAPS[ctx.primitiveId];
  return cap ? { proceed: true, modifiedMaxSteps: cap } : { proceed: true };
}

type McpToolLike = { mcp?: { annotations?: { readOnlyHint?: boolean } } };

/** Only tools their MCP server marks read-only (readOnlyHint true); unmarked tools count as writes. */
export function readOnlyTools<T extends McpToolLike>(tools: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(tools).filter(([, t]) => t.mcp?.annotations?.readOnlyHint === true));
}

/** The read-only tools of the stack server only (stack_*): the hotel's config, topics, settings and capabilities. */
export const stackReadTools = <T extends McpToolLike>(tools: Record<string, T>) => Object.fromEntries(Object.entries(readOnlyTools(tools)).filter(([name]) => name.startsWith('stack_')));
