import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Agent } from '@mastra/core/agent';
import { AnthropicCacheProcessor } from '@mastra/core/processors';
import { TaskSignalProvider } from '@mastra/core/signals';
import { Workspace, LocalFilesystem, WORKSPACE_TOOLS } from '@mastra/core/workspace';
import { Memory } from '@mastra/memory';
import { LibSQLStore, LibSQLVector } from '@mastra/libsql';
import { dataUrl, repoRoot } from '../../../paths.js';
import { model } from '../../../platform.js';
import { codeApproval, withPolicy } from '../../policy.js';
import { delegationStart } from '../../subagents.js';
import { mcp } from '../mcp.js';
import { dossOwnTools, subagents } from './supervisor.js';

// DOSS, in the Mastra Agent Harness layout (one module per agent), as a supervisor (Mastra subagents): it talks
// with the owner, reads, plans with them and delegates. The planner writes specs; the four hotel editors propose
// edits to their own kind of hotel file and DOSS applies a change's whole set once (apply_change, one
// update_hotel call); the coder builds one spec part at a time in a draft, the reviewer reads the draft, and the
// researcher does slow read-only lookups in the background. Approvals stay with DOSS (apply_code_change,
// sync_phone_agent, MCP writes), and any a subagent hits surface through DOSS to the person, as Mastra
// propagates them up the delegation. Instructions live in src/doss/instructions.md, with the code-approval
// policy (src/doss/policy.ts) filled in.

const root = repoRoot();
const policy = codeApproval();

// Skills only: read-only, so DOSS can't rewrite its own skills except through save_skill (approval).
const workspace = new Workspace({
  id: 'doss-skills',
  name: 'DOSS skills',
  filesystem: new LocalFilesystem({ basePath: join(root, 'doss-skills'), readOnly: true }),
  skills: ['builtin', 'learned'],
  tools: {
    [WORKSPACE_TOOLS.FILESYSTEM.WRITE_FILE]: { enabled: false },
    [WORKSPACE_TOOLS.FILESYSTEM.EDIT_FILE]: { enabled: false },
    [WORKSPACE_TOOLS.FILESYSTEM.DELETE]: { enabled: false },
  },
});

// All of Mastra's memory features, so DOSS remembers owners across Studio chats:
// observational memory (recent turns + condensed observations, searchable across threads),
// working memory (per-owner profile), semantic recall (by meaning, across threads), thread titles.
const memory = new Memory({
  storage: new LibSQLStore({ id: 'doss-memory', url: dataUrl('doss-mastra.db') }),
  vector: new LibSQLVector({ id: 'doss-memory-vector', url: dataUrl('doss-vector.db') }),
  embedder: 'openai/text-embedding-3-small',
  options: {
    observationalMemory: { model: 'anthropic/claude-opus-5-5', scope: 'thread', retrieval: { vector: true } },
    workingMemory: {
      enabled: true,
      scope: 'resource',
      template: `# Owner
- Name:
- Role (owner, manager, Dextr team):
- Hotels they manage (folder names):
- How they like to be talked to:

# Standing decisions
- (policies or preferences they've settled, with the date)

# Open requests
- (what they asked for that isn't done yet)
`,
    },
    semanticRecall: { topK: 4, messageRange: { before: 1, after: 1 }, scope: 'resource' },
    generateTitle: true,
  },
});

export const doss = new Agent({
  id: 'doss',
  name: 'DOSS',
  description: 'Master agent for the hotel agentic stack: adds and edits configs, prompt sections, knowledge base topics and backend code in the local repo.',
  metadata: {
    suggestedPrompts: [
      'How did our phone agent do this week at Lakeside?',
      'Charge $30 per pet per night in the Suite only',
      'Add a knowledge base topic about our wedding packages',
      'Danny should offer a cheaper room when a caller says the price is too high',
    ],
  },
  instructions: () => withPolicy(readFileSync(join(root, 'src', 'doss', 'instructions.md'), 'utf8'), policy),
  model: model('anthropic/claude-opus-5-5'),
  // Its own tools (supervisor.ts), with the MCP servers' tools looked up per request.
  tools: async () => dossOwnTools(await mcp.listTools()),
  agents: subagents,
  // The researcher runs as a background task: DOSS keeps talking, the result comes back into the thread.
  // modelOverrides off: always in the background, and no _background fields in the tool schema.
  backgroundTasks: { tools: { researcher: { enabled: true, timeoutMs: 15 * 60_000, modelOverrides: false } } },
  workspace,
  memory,
  // Anthropic prompt caching: instructions, tools, memory and the conversation so far are read back from the
  // cache on every step instead of being processed again (a 1-hour TTL, since owners pause between turns).
  inputProcessors: [new AnthropicCacheProcessor({ ttl: '1h' })],
  signals: [new TaskSignalProvider()],
  // autoResume continues after ask_user answers; save_skill (requireApproval) still needs a person.
  // Each delegation runs with its subagent's step cap, and the coder only with a spec (src/doss/subagents.ts).
  // Result references let DOSS hand the planner's spec to an editor or the coder verbatim (contextFromRefs).
  defaultOptions: { maxSteps: 60, autoResumeSuspendedTools: true, delegation: { onDelegationStart: delegationStart, enableResultReferences: true } },
});
