import { repoRoot } from '../../paths.js';
import { dossMcp } from '../mcp.js';

// One client for ResNexus, Dextr data and the agentic stack (mcp.json), shared by DOSS and its researcher.
export const mcp = dossMcp(repoRoot());
