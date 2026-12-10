import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MCPClient } from '@mastra/mcp';
import { repoRoot } from '../paths.js';

// DOSS's MCP servers come from mcp.json, so adding a PMS or data source is a config change, not code
// in DOSS. Tools the server marks read-only run freely; everything else needs a person's approval.

type ServerEntry = { command: string; args?: string[]; env?: Record<string, string> };

/** Replaces ${ROOT} and ${NAME} (from env); an unset variable becomes empty and is dropped from env. */
export function interpolate(value: string, root: string, env: NodeJS.ProcessEnv): string {
  return value.replace(/\$\{(\w+)\}/g, (_m, k: string) => (k === 'ROOT' ? root : (env[k] ?? '')));
}

export function readMcpConfig(root: string, env: NodeJS.ProcessEnv = process.env) {
  const file = JSON.parse(readFileSync(join(root, 'mcp.json'), 'utf8')) as { mcpServers: Record<string, ServerEntry> };
  const servers = Object.entries(file.mcpServers).map(([name, s]) => [
    name,
    {
      command: interpolate(s.command, root, env),
      args: (s.args ?? []).map((a) => interpolate(a, root, env)),
      env: Object.fromEntries(Object.entries(s.env ?? {}).map(([k, v]) => [k, interpolate(v, root, env)]).filter(([, v]) => v !== '')),
    },
  ] as const);
  // A server whose program isn't installed here (e.g. a sibling project) is skipped, not fatal for DOSS.
  const installed = servers.filter(([name, s]) => {
    const ok = !s.command.startsWith('/') || existsSync(s.command);
    if (!ok) console.warn(`[doss] MCP server "${name}" skipped: ${s.command} isn't installed`);
    return ok;
  });
  return Object.fromEntries(installed);
}

/**
 * Reads never need a person's approval; neither do local, non-destructive bookkeeping writes (closing a job,
 * marking a charge collected). Anything destructive or reaching outside services (reservations, refunds) does.
 */
export const needsApproval = (annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean }) =>
  !annotations?.readOnlyHint && !(annotations?.destructiveHint === false && annotations?.openWorldHint === false);

export function dossMcp(root = repoRoot()) {
  const servers = readMcpConfig(root);
  return new MCPClient({
    id: 'doss-mcp',
    servers: Object.fromEntries(Object.entries(servers).map(([name, s]) => [name, { ...s, requireToolApproval: ({ annotations }: { annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean } }) => needsApproval(annotations) }])),
  });
}
