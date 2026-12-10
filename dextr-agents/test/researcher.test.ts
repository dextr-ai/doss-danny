import { describe, expect, it, vi } from 'vitest';

// The researcher's tools come from DOSS's MCP client; a stand-in returns a read and two writes.
vi.mock('../src/doss/mastra/mcp.js', () => ({
  mcp: {
    listTools: async () => ({
      dextr_call_insights: { id: 'call_insights', mcp: { annotations: { readOnlyHint: true } } },
      dextr_complete_task: { id: 'complete_task', mcp: { annotations: { readOnlyHint: false, destructiveHint: false } } },
      resnexus_cancel_reservation: { id: 'cancel_reservation' },
    }),
  },
}));

describe('DOSS subagents: the researcher', () => {
  it('gets only read-only MCP tools, and nothing else', async () => {
    const { researcher } = await import('../src/doss/mastra/agents/researcher.js');
    expect(Object.keys(await researcher.listTools())).toEqual(['dextr_call_insights']);
    expect(researcher.hasOwnWorkspace()).toBe(false);
  });
});
