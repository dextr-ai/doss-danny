import { Mastra } from '@mastra/core';
import { LibSQLStore } from '@mastra/libsql';
import { PinoLogger } from '@mastra/loggers';
import { dataUrl } from '../../paths.js';
import { observability } from '../../platform.js';
import { serverAuth } from '../../auth.js';
import { doss } from './agents/doss.js';

// DOSS: hotel-scope master agent. Owners and the Dextr team use it in Mastra Studio.
export const mastra = new Mastra({
  agents: { doss },
  storage: new LibSQLStore({ id: 'doss-mastra', url: dataUrl('doss-mastra.db') }),
  logger: new PinoLogger({ name: 'doss', level: 'info' }),
  observability: observability('doss'),
  // Background tasks (the researcher): results come back into the owner's thread. untilIdle streams (Studio)
  // stay open between turns long enough for the slowest task to report back.
  backgroundTasks: { enabled: true, globalConcurrency: 10, perAgentConcurrency: 5, defaultTimeoutMs: 15 * 60_000, untilIdleMaxIdleMs: 20 * 60_000 },
  server: {
    // Studio and Mastra's built-in API (agents, tools, memory) need DOSS_API_KEY.
    auth: serverAuth('doss', process.env.DOSS_API_KEY, 'DOSS_ALLOW_UNAUTHENTICATED'),
    port: Number(process.env.DOSS_PORT ?? 4112),
    host: process.env.DOSS_HOST ?? 'localhost', // owner-facing tools stay off the network until there's real auth
    // Building and testing code in a draft takes minutes; the default (3 min) cut those requests off.
    timeout: 30 * 60_000,
  },
});
