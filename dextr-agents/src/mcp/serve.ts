import { MCPServer } from '@mastra/mcp';
import { resnexusTools } from './resnexus.js';
import { dextrTools } from './dextr.js';
import { stackTools } from './stack.js';

// Starts one of the MCP servers on stdio: `tsx src/mcp/serve.ts <resnexus|dextr|stack>`.
// Registered for DOSS (and any MCP client) in mcp.json.

const SERVERS = {
  resnexus: { name: 'ResNexus', description: 'ResNexus Availability Exchange API for a hotel: property, rooms, availability, rates, quotes, reservations.', tools: resnexusTools },
  dextr: { name: 'Dextr data', description: 'Dextr’s data for a hotel: Danny’s calls, messages and bookings, and Dextr PMS orders, charges and catalog.', tools: dextrTools },
  stack: { name: 'Agentic stack', description: 'How the agents are built: hotels, config types, Danny’s tools, PMS capabilities, compiled prompts and SOPs.', tools: stackTools },
} as const;

const which = process.argv[2] as keyof typeof SERVERS;
const s = SERVERS[which];
if (!s) {
  console.error(`usage: serve.ts <${Object.keys(SERVERS).join('|')}>`);
  process.exit(1);
}
await new MCPServer({ id: `dextr-${which}`, name: s.name, description: s.description, version: '0.1.0', tools: s.tools }).startStdio();
