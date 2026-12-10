import { askUserTool } from '@mastra/core/tools';
import { dossTools } from '../../tools.js';
import { applyChangeTool } from '../../proposals.js';
import { planner } from './planner.js';
import { kbEditor, promptEditor, settingsEditor, sopEditor } from './editors.js';
import { coder } from './coder.js';
import { reviewer } from './reviewer.js';
import { researcher } from './researcher.js';

// What DOSS supervises with, apart from its memory and model (doss.ts), so the scoping is tested without
// opening DOSS's storage (test/subagents.test.ts).

/** DOSS's subagents, by the key Mastra names their tools with (agent-<key>). */
export const subagents = {
  planner,
  'sop-editor': sopEditor,
  'settings-editor': settingsEditor,
  'prompt-editor': promptEditor,
  'kb-editor': kbEditor,
  coder,
  reviewer,
  researcher,
};

/**
 * DOSS's own tools: reads, undo, the Dextr team and approved steps, apply_change for the editors' proposals, and
 * whatever the MCP servers offer (reads run freely, writes need a person's approval). No update_hotel and no
 * draft writes: the editors and the coder do those.
 */
export const dossOwnTools = <T>(mcpTools: Record<string, T>) => ({ ...mcpTools, ...dossTools, apply_change: applyChangeTool, ask_user: askUserTool });
