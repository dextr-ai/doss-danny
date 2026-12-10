import { z } from 'zod';
import * as R from '../hotelkit/rules.js';
import type { HotelBundle } from '../hotelkit/schema.js';
import { buildSystemPrompt } from '../hotelkit/prompt.js';
import { dannyTools, enabledTools } from './tools.js';
import { VOICE_PROFILE } from './voice-profile.js';

// Pure translation between our hotel config and Vapi's shapes. No network calls here.

/** The Vapi assistant for a hotel: compiled prompt + tools pointing at Danny's webhook. */
/** Booking lookups offer the model only the ways this hotel allows (setting reservation_lookup), so Danny doesn't try one that will be refused. */
function narrowLookupMethods(b: HotelBundle, parameters: Record<string, unknown>) {
  const method = (parameters.properties as Record<string, { enum?: string[] }> | undefined)?.method;
  if (!method?.enum?.includes('caller_id')) return;
  const allowed = method.enum.filter((m) => R.lookupPolicy(b.rules, m as R.LookupMethod).allowed);
  if (allowed.length) method.enum = allowed;
}

export function buildAssistant(b: HotelBundle, opts: { publicBaseUrl: string; secret?: string }) {
  const base = `${opts.publicBaseUrl.replace(/\/$/, '')}/vapi/${b.hotel.slug}`;
  const headers = opts.secret ? { headers: { 'x-vapi-secret': opts.secret } } : {};
  const server = { url: `${base}/tools`, ...headers };
  const tools = enabledTools(b, 'voice').map((name) => {
    const { $schema: _s, ...parameters } = cleanSchema(z.toJSONSchema(dannyTools[name].schema, { io: 'input' })) as Record<string, unknown>;
    narrowLookupMethods(b, parameters);
    return {
      type: 'function',
      function: { name, description: b.tools[name]?.description ?? dannyTools[name].description, parameters },
      server,
      // Filler while we look things up, so the caller doesn't hear silence. Silent for take_message.
      messages: [{ type: 'request-start', content: b.tools[name]?.filler ?? (name === 'take_message' ? '' : b.hotel.voice.lookup_filler) }],
    };
  });
  const { model, voice, transcriber, keyterms, ...shared } = VOICE_PROFILE;
  const keyterm = [...new Set([b.hotel.name, ...keyterms, ...b.hotel.voice.keyterms])];
  const name = b.hotel.voice.agent_name;
  return {
    ...shared,
    name: `${name} - ${b.hotel.slug}`.slice(0, 40),
    firstMessage: b.hotel.voice.first_message ?? `Hello, this is ${b.hotel.name}, ${name} speaking on a recorded line. How can I help you?`,
    endCallMessage: b.hotel.vapi.end_call_message ?? `Thanks for calling ${b.hotel.name}. Have a great day.`,
    transcriber: b.hotel.vapi.transcriber ?? { ...transcriber, keyterm },
    voice: b.hotel.vapi.voice ?? voice,
    model: {
      ...model,
      ...b.hotel.vapi.model,
      messages: [{ role: 'system', content: buildSystemPrompt(b, 'voice') }],
      tools,
    },
    // Call lifecycle webhooks (end-of-call-report feeds caller history). Setting serverMessages
    // replaces Vapi's default list, so name everything we want. Vapi sends the report once
    // unless backoffPlan is set; we dedupe on call id.
    server: {
      url: `${base}/events`,
      ...headers,
      backoffPlan: { type: 'exponential', maxRetries: 3, baseDelaySeconds: 1, excludedStatusCodes: [400, 401, 403, 404] },
    },
    serverMessages: ['end-of-call-report'],
    metadata: { dextrHotel: b.hotel.slug },
  };
}

// ---- assistant-request (inbound call, before pickup) ----

export type AssistantRequestReply =
  | { error: string }
  | { assistantId: string; assistantOverrides: { firstMessage?: string; variableValues: Record<string, string> } };

/** What to tell Vapi when a call comes in. Every prompt variable is always sent. */
export function assistantRequestReply(opts: {
  assistantId: string;
  blocked: boolean;
  callerContext: string;
  callerName?: string;
  firstMessage?: string;
}): AssistantRequestReply {
  if (opts.blocked) return { error: "Sorry, we can't take your call. Goodbye." };
  return {
    assistantId: opts.assistantId,
    assistantOverrides: {
      ...(opts.firstMessage ? { firstMessage: opts.firstMessage } : {}),
      variableValues: { caller_context: opts.callerContext, caller_name: opts.callerName ?? '' },
    },
  };
}

/** Drops zod's MAX_SAFE_INTEGER bounds; they're noise in a tool schema. */
const cleanSchema = (schema: unknown) =>
  JSON.parse(JSON.stringify(schema, (k, v) => ((k === 'maximum' || k === 'minimum') && Math.abs(v) === Number.MAX_SAFE_INTEGER ? undefined : v)));

// ---- webhook parsing ----

const ToolCallsMessage = z.object({
  message: z.object({
    type: z.literal('tool-calls'),
    call: z
      .object({
        id: z.string().optional(),
        customer: z.object({ number: z.string().optional() }).optional(),
        monitor: z.object({ controlUrl: z.string().url().optional() }).passthrough().optional(), // live call control (transfers)
      })
      .passthrough()
      .optional(),
    customer: z.object({ number: z.string().optional() }).optional(),
    toolCallList: z.array(
      z.object({
        id: z.string(),
        function: z.object({ name: z.string(), arguments: z.union([z.record(z.string(), z.unknown()), z.string()]) }),
      }),
    ),
  }),
});

export type ParsedToolCalls = { callId?: string; callerPhone?: string; controlUrl?: string; calls: { id: string; name: string; args: unknown }[] };

/** Extracts the tool calls from a Vapi "tool-calls" webhook body, or null if it isn't one. */
export function parseToolCalls(body: unknown): ParsedToolCalls | null {
  const p = ToolCallsMessage.safeParse(body);
  if (!p.success) return null;
  const m = p.data.message;
  return {
    callId: m.call?.id,
    callerPhone: m.call?.customer?.number ?? m.customer?.number,
    controlUrl: m.call?.monitor?.controlUrl,
    calls: m.toolCallList.map((c) => ({
      id: c.id,
      name: c.function.name,
      args: typeof c.function.arguments === 'string' ? safeJson(c.function.arguments) : c.function.arguments,
    })),
  };
}

const safeJson = (s: string) => {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
};

const Customer = z.object({ number: z.string().optional() }).passthrough().optional();
const CallInfo = z.object({ id: z.string().optional(), type: z.string().optional(), customer: Customer }).passthrough().optional();

const AssistantRequestMessage = z.object({
  message: z.object({ type: z.literal('assistant-request'), call: CallInfo, customer: Customer }).passthrough(),
});

const EndOfCallReportMessage = z.object({
  message: z
    .object({
      type: z.literal('end-of-call-report'),
      call: CallInfo,
      customer: Customer,
      startedAt: z.string().optional(),
      endedAt: z.string().optional(),
      endedReason: z.string().optional(),
      durationSeconds: z.number().optional(),
      cost: z.number().optional(),
      transcript: z.string().optional(), // legacy location
      artifact: z.object({ transcript: z.string().optional() }).passthrough().optional(),
    })
    .passthrough(),
});

export type CallReport = {
  callId: string;
  callerPhone?: string;
  callType?: string;
  startedAt?: string;
  endedAt?: string;
  endedReason?: string;
  durationSeconds?: number;
  cost?: number;
  transcript: string;
};

export type ServerMessage =
  | { type: 'assistant-request'; callId?: string; callerPhone?: string }
  | { type: 'end-of-call-report'; report: CallReport }
  | { type: 'other'; name: string };

/** Classifies a Vapi server message posted to /vapi/<hotel>/events. */
export function parseServerMessage(body: unknown): ServerMessage | null {
  const ar = AssistantRequestMessage.safeParse(body);
  if (ar.success) {
    const m = ar.data.message;
    return { type: 'assistant-request', callId: m.call?.id, callerPhone: m.call?.customer?.number ?? m.customer?.number };
  }
  const eoc = EndOfCallReportMessage.safeParse(body);
  if (eoc.success) {
    const m = eoc.data.message;
    if (!m.call?.id) return null; // can't store a call without its id
    const duration =
      m.durationSeconds ?? (m.startedAt && m.endedAt ? (Date.parse(m.endedAt) - Date.parse(m.startedAt)) / 1000 : undefined);
    return {
      type: 'end-of-call-report',
      report: {
        callId: m.call.id,
        callerPhone: m.call.customer?.number ?? m.customer?.number,
        callType: m.call.type,
        startedAt: m.startedAt,
        endedAt: m.endedAt,
        endedReason: m.endedReason,
        durationSeconds: Number.isFinite(duration) ? duration : undefined,
        cost: m.cost,
        transcript: m.artifact?.transcript ?? m.transcript ?? '',
      },
    };
  }
  const type = (body as { message?: { type?: unknown } })?.message?.type;
  return typeof type === 'string' ? { type: 'other', name: type } : null;
}

/** Vapi wants a flat single-line string per result. */
export function toVapiResult(id: string, out: { result?: unknown; error?: string }) {
  return out.error !== undefined ? { toolCallId: id, error: out.error } : { toolCallId: id, result: JSON.stringify(out.result) };
}
