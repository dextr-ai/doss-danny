// usage: node --env-file=<repo>/.env --import tsx doss-stream.mts <thread> "<owner message>" [timeout-minutes=10]
// Sends one owner message to DOSS over its HTTP stream route with untilIdle (POST /api/agents/doss/stream, body
// { messages, memory, untilIdle }), so background tasks (the researcher) report back on the same stream, like
// Studio. Prints tool calls and delegations (agent-*), approvals/suspensions, background task events and the final
// text, as they arrive. Every raw chunk is saved to runs/<thread>-stream-<n>.jsonl. Never approves anything.
import { appendFileSync, readdirSync } from 'node:fs';

const [thread, message, minutesArg] = process.argv.slice(2);
if (!thread || !message) {
  console.error('usage: doss-stream.mts <thread> "<message>" [timeout-minutes=10]');
  process.exit(1);
}
const minutes = Number(minutesArg ?? 10);
const T = new URL('./runs', import.meta.url).pathname;
const n = readdirSync(T).filter((f) => f.startsWith(`${thread}-stream-`)).length + 1;
const log = `${T}/${thread}-stream-${n}.jsonl`;
const t0 = Date.now();
const at = () => `[${String(Math.round((Date.now() - t0) / 1000)).padStart(4)}s]`;
const short = (x: unknown, max = 300) => {
  const s = typeof x === 'string' ? x : JSON.stringify(x);
  return s && s.length > max ? `${s.slice(0, max)}…` : s;
};

const controller = new AbortController();
const timer = setTimeout(() => controller.abort(new Error(`timeout after ${minutes} min`)), minutes * 60_000);

let text = '';
let finishes = 0;
const seenCalls = new Set<string>();

function show(c: any) {
  const p = c.payload ?? {};
  switch (c.type) {
    case 'text-delta':
      text += p.text ?? '';
      return;
    case 'tool-call': {
      if (seenCalls.has(p.toolCallId)) return;
      seenCalls.add(p.toolCallId);
      const name = String(p.toolName);
      const kind = name.startsWith('agent-') ? 'DELEGATE' : name.startsWith('workflow-') ? 'WORKFLOW' : 'TOOL';
      console.log(`${at()} ${kind} ${name} ${short(p.args, kind === 'TOOL' ? 300 : 600)}`);
      return;
    }
    case 'tool-result':
      console.log(`${at()}   -> ${p.toolName} ${short(p.result, 400)}`);
      return;
    case 'tool-error':
      console.log(`${at()}   !! ${p.toolName} ${short(p.error, 400)}`);
      return;
    case 'tool-call-approval':
      console.log(`${at()} WAITING FOR APPROVAL ${p.toolName}${p.delegatedToolName ? ` (in ${p.delegatedToolName})` : ''} ${short(p.args, 400)} -- not approving; stop here`);
      return;
    case 'tool-call-suspended':
      console.log(`${at()} SUSPENDED ${p.toolName} ${short(p.suspendPayload, 800)}`);
      return;
    case 'finish':
    case 'step-finish':
      if (c.type === 'finish') {
        finishes += 1;
        console.log(`${at()} TURN FINISHED (${p.stepResult?.reason ?? p.finishReason ?? '?'})${text ? `\n--- DOSS ---\n${text}\n------------` : ''}`);
        text = '';
      }
      return;
    case 'error':
      console.log(`${at()} ERROR ${short(p.error ?? p, 800)}`);
      return;
    default:
      if (String(c.type).startsWith('background-task-')) console.log(`${at()} ${c.type.toUpperCase()} ${short({ taskId: p.taskId, toolName: p.toolName, toolCallId: p.toolCallId, status: p.status, error: p.error, result: p.result }, 600)}`);
  }
}

try {
  const res = await fetch('http://localhost:4112/api/agents/doss/stream', {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: `Bearer ${process.env.DOSS_API_KEY}` },
    body: JSON.stringify({
      messages: [{ role: 'user', content: message }],
      memory: { thread, resource: `owner-${thread}` },
      untilIdle: { maxIdleMs: minutes * 60_000 },
      maxSteps: 60,
    }),
    signal: controller.signal,
  });
  if (!res.ok || !res.body) {
    console.log(`HTTP ${res.status}: ${short(await res.text(), 1000)}`);
    process.exit(1);
  }
  console.log(`${at()} streaming (saving chunks to ${log})`);
  const decoder = new TextDecoder();
  let buf = '';
  for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
    buf += decoder.decode(part, { stream: true });
    let i: number;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const event = buf.slice(0, i);
      buf = buf.slice(i + 2);
      for (const line of event.split('\n')) {
        if (!line.startsWith('data: ')) continue;
        const data = line.slice(6);
        if (data === '[DONE]') continue;
        appendFileSync(log, `${data}\n`);
        try {
          show(JSON.parse(data));
        } catch {
          console.log(`${at()} (unparsed) ${short(data)}`);
        }
      }
    }
  }
  if (text) console.log(`--- DOSS (unfinished turn) ---\n${text}`);
  console.log(`${at()} STREAM CLOSED after ${finishes} turn(s)`);
} catch (e) {
  if (text) console.log(`--- DOSS (so far) ---\n${text}`);
  console.log(`${at()} STOPPED: ${(e as Error).message}`);
  process.exitCode = 2;
} finally {
  clearTimeout(timer);
}
