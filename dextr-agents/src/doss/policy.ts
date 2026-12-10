// DOSS's platform policy: who approves code before it goes live. For now the owner does; later a Dextr
// engineer will. Read once from the env (DOSS_CODE_APPROVAL=owner|dextr); the wording helpers are pure, so
// every text that names the approver (tool descriptions, DOSS's instructions, the owner's SOP view) follows it.

export const CODE_APPROVALS = ['owner', 'dextr'] as const;
export type CodeApproval = (typeof CODE_APPROVALS)[number];
export const DEFAULT_CODE_APPROVAL: CodeApproval = 'owner';

/** A DOSS_CODE_APPROVAL value as a policy; anything else (unset, misspelt) is the default, with a warning. */
export function parseCodeApproval(raw: string | undefined): { policy: CodeApproval; warning?: string } {
  const v = raw?.trim().toLowerCase();
  if (!v) return { policy: DEFAULT_CODE_APPROVAL };
  if ((CODE_APPROVALS as readonly string[]).includes(v)) return { policy: v as CodeApproval };
  return { policy: DEFAULT_CODE_APPROVAL, warning: `DOSS_CODE_APPROVAL="${raw}" isn't one of ${CODE_APPROVALS.join(', ')}: using ${DEFAULT_CODE_APPROVAL}` };
}

const warned = new Set<string>();
/** The policy this process runs with (env read at the edge); a bad value is warned about once. */
export function codeApproval(env: NodeJS.ProcessEnv = process.env): CodeApproval {
  const { policy, warning } = parseCodeApproval(env.DOSS_CODE_APPROVAL);
  if (warning && !warned.has(warning)) {
    warned.add(warning);
    console.warn(`[doss] ${warning}`);
  }
  return policy;
}

/** How DOSS tells the owner who approves code: "you approve it" / "a Dextr engineer approves it". */
export const approverPhrase = (p: CodeApproval) => (p === 'owner' ? 'you approve it' : 'a Dextr engineer approves it');

/** Who approves code, in the third person (tool texts for DOSS): "the owner" / "a Dextr engineer". */
export const approverName = (p: CodeApproval) => (p === 'owner' ? 'the owner' : 'a Dextr engineer');

/** How owners see a topic's "Not live yet" sentences. */
export const notLiveYetLabel = (p: CodeApproval) => (p === 'owner' ? 'Waiting for the code to be built and approved' : 'Waiting for someone from the team to approve it');

/** The values {{policy.<name>}} stands for in DOSS's instructions. */
export function policyValues(p: CodeApproval): Record<string, string> {
  return {
    approver: approverName(p),
    approver_phrase: approverPhrase(p),
    not_live_yet: notLiveYetLabel(p),
    code_approval:
      p === 'owner'
        ? 'The owner approves code: after the reviewer, tell them what the change does and what the review found, then they approve `apply_code_change` themselves.'
        : 'A Dextr engineer approves code, never the owner: tell the owner the Dextr team reviews it and what you will switch on once it is approved.',
  };
}

/** Fills {{policy.<name>}} in a text; other placeholders ({{facts.x}}, {{explain.x}}) are left alone. */
export function withPolicy(text: string, p: CodeApproval): string {
  const values = policyValues(p);
  return text.replace(/\{\{\s*policy\.(\w+)\s*\}\}/g, (m, k: string) => values[k] ?? m);
}
