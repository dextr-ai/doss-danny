import { describe, expect, it } from 'vitest';
import { interpolate, needsApproval, readMcpConfig } from '../src/doss/mcp.js';
import { resnexusTools } from '../src/mcp/resnexus.js';
import { dextrTools } from '../src/mcp/dextr.js';
import { stackTools } from '../src/mcp/stack.js';

const REPO = new URL('..', import.meta.url).pathname.replace(/\/$/, '');

describe('DOSS MCP config', () => {
  it('fills ${ROOT} and env vars, and drops unset env', () => {
    expect(interpolate('${ROOT}/x ${A}', '/r', { A: 'a' })).toBe('/r/x a');
    const cfg = readMcpConfig(REPO, { RESNEXUS_USERNAME: 'u' });
    expect(cfg.resnexus.env).toEqual({ DEXTR_ROOT: REPO, RESNEXUS_USERNAME: 'u' });
    expect(cfg.stack.args).toEqual([`${REPO}/src/mcp/serve.ts`, 'stack']);
  });

  it('reads and local, non-destructive bookkeeping skip approval; anything else needs it', () => {
    expect(needsApproval({ readOnlyHint: true })).toBe(false);
    expect(needsApproval({ readOnlyHint: false, destructiveHint: false, openWorldHint: false })).toBe(false); // e.g. closing a job
    expect(needsApproval({ readOnlyHint: false, destructiveHint: true, openWorldHint: true })).toBe(true); // reservations, refunds
    expect(needsApproval({ readOnlyHint: false })).toBe(true);
    expect(needsApproval(undefined)).toBe(true);
  });

  it('every MCP tool declares whether it is read-only; only writes are non-read-only', () => {
    const all = { ...resnexusTools, ...dextrTools, ...stackTools };
    const writes = Object.entries(all).filter(([, t]) => !t.mcp?.annotations?.readOnlyHint).map(([n]) => n).sort();
    expect(writes).toEqual(['cancel_reservation', 'complete_task', 'create_reservation', 'modify_reservation', 'reopen_task', 'set_charge_status', 'set_order_status']);
    // Reservations reach ResNexus: they always need approval.
    for (const n of ['cancel_reservation', 'create_reservation', 'modify_reservation']) expect(needsApproval(all[n as keyof typeof all].mcp?.annotations)).toBe(true);
    for (const t of Object.values(all)) expect(t.mcp?.annotations?.readOnlyHint).toBeTypeOf('boolean');
  });

  it('ResNexus writes refuse hotels without write_enabled', async () => {
    const res = await (resnexusTools.cancel_reservation.execute as (a: unknown, c: unknown) => Promise<unknown>)({ hotel: 'no-such-hotel', external_id: 'X' }, {}).catch((e: Error) => e);
    expect(res).toBeInstanceOf(Error);
  });
});
