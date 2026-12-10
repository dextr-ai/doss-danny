import { z } from 'zod';
import type { Channel, HotelBundle } from '../hotelkit/schema.js';
import type { ToolInfo } from '../hotelkit/lint.js';
import * as R from '../hotelkit/rules.js';
import { availabilityTools } from './tools/availability.js';
import { bookingTools } from './tools/bookings.js';
import { serviceTools } from './tools/service.js';
import { paymentTools } from './tools/payments.js';
import type { Tool, ToolCtx } from './tools/kit.js';

// Danny's tools, defined once. The same definitions feed the Vapi assistant (JSON schema) and the webhook
// that runs them. Each tool returns plain data for the model to speak from; which tools a hotel uses, per
// channel, is its tools.yaml.

export type { ToolCtx } from './tools/kit.js';
export { cancellationTerms } from './tools/kit.js';

export const dannyTools = { ...availabilityTools, ...bookingTools, ...paymentTools, ...serviceTools } satisfies Record<string, Tool<z.ZodType>>;

export type DannyToolName = keyof typeof dannyTools;

/** The tools a hotel switches on for a channel in its tools.yaml. */
export function enabledTools(b: HotelBundle, channel: Channel = 'voice'): DannyToolName[] {
  return (Object.keys(dannyTools) as DannyToolName[]).filter((n) => b.tools[n]?.channels.includes(channel));
}

/** Validates arguments and runs one tool. Errors come back as { error } so the model can recover. */
export async function runTool(ctx: ToolCtx, name: string, rawArgs: unknown): Promise<{ result?: unknown; error?: string }> {
  if (!(enabledTools(ctx.bundle, ctx.channel ?? 'voice') as string[]).includes(name)) return { error: `Unknown tool ${name}` };
  if (R.isBlocked(ctx.bundle.rules, ctx.callerPhone)) return { error: 'This caller cannot be helped. Politely end the call.' };
  const t = dannyTools[name as DannyToolName] as Tool<z.ZodType>;
  const args = t.schema.safeParse(rawArgs ?? {});
  if (!args.success) return { error: `Invalid arguments: ${args.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}` };
  try {
    return { result: await t.run(ctx, args.data) };
  } catch (e) {
    console.error(`[danny] tool ${name} failed`, e);
    return { error: 'The system had a problem with that request. Apologise and offer to take a message.' };
  }
}

/** Name + PMS needs of every tool, for the linter. */
export const toolRegistry: ToolInfo[] = Object.entries(dannyTools).map(([name, t]) => ({ name, requires_pms: t.requires_pms }));
