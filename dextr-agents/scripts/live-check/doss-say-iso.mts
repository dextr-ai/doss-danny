// usage: node --env-file=<repo>/.env --import tsx doss-say.mts <thread> "<owner message>"
// Sends one owner message to DOSS on a thread and prints a compact summary; the full JSON is saved under runs/.
import { writeFileSync, readdirSync } from 'node:fs';
// DOSS can work for many minutes on one message: wait up to 30 minutes for its reply (fetch's default is 5).
const { Agent, setGlobalDispatcher } = await import('undici');
setGlobalDispatcher(new Agent({ headersTimeout: 30 * 60_000, bodyTimeout: 30 * 60_000 }));
const [thread, message] = process.argv.slice(2);
if (!thread || !message) { console.error('usage: doss-say.mts <thread> "<message>"'); process.exit(1); }
const T = new URL('./runs', import.meta.url).pathname;
const t0 = Date.now();
const res = await fetch(`${process.env.DOSS_URL ?? 'http://localhost:4112'}/api/agents/doss/generate`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', Authorization: `Bearer ${process.env.DOSS_API_KEY}` },
  body: JSON.stringify({ messages: [{ role: 'user', content: message }], memory: { thread, resource: `owner-${thread}` }, maxSteps: 60 }),
  signal: AbortSignal.timeout(28 * 60_000),
});
const d: any = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
const n = readdirSync(T).filter((f) => f.startsWith(thread + '-')).length + 1;
writeFileSync(`${T}/${thread}-${n}.json`, JSON.stringify(d, null, 1));
console.log(`(${Math.round((Date.now() - t0) / 1000)}s, saved ${thread}-${n}.json)`);
if (d.error) { console.log('ERROR:', String(d.error).slice(0, 500)); process.exit(0); }
const calls = (d.steps ?? []).flatMap((s: any) => s.toolCalls ?? []).map((c: any) => ({ name: c.payload?.toolName ?? c.toolName, args: c.payload?.args ?? c.args }));
const results = (d.steps ?? []).flatMap((s: any) => s.toolResults ?? []).map((r: any) => ({ name: r.payload?.toolName ?? r.toolName, result: r.payload?.result ?? r.result }));
console.log('TOOLS:', calls.map((c: any) => c.name).join(', ') || '(none)');
for (const c of calls) {
  if (c.name === 'update_hotel') console.log('  update_hotel edits:', JSON.stringify((c.args?.edits ?? []).map((e: any) => `${e.kind}:${e.target}`)), 'confirm:', JSON.stringify(c.args?.confirm ?? []));
  if (c.name === 'draft_code_change') console.log('  draft files:', JSON.stringify((c.args?.changes ?? []).map((x: any) => `${x.op}:${x.path}`)));
}
for (const r of results) {
  if (['update_hotel', 'undo_change'].includes(r.name)) console.log(`  ${r.name} ->`, JSON.stringify({ applied: r.result?.applied, files: r.result?.files, reason: r.result?.reason, errors: r.result?.errors?.slice?.(0, 4), phone_agent: r.result?.phone_agent }).slice(0, 900));
  if (r.name === 'draft_code_change') console.log('  draft ->', JSON.stringify({ draft_id: r.result?.draft_id, checks_passed: r.result?.checks_passed, reason: r.result?.reason, next: r.result?.next }).slice(0, 600));
}
console.log('FINISH:', d.finishReason);
const sp = d.suspendPayload;
if (d.finishReason === 'suspended') {
  const q = sp?.suspendPayload?.question ?? sp?.question;
  if (q) console.log('DOSS ASKS (answer with your next message):\n' + q + ((sp?.suspendPayload?.options ?? sp?.options) ? '\nOPTIONS: ' + JSON.stringify(sp?.suspendPayload?.options ?? sp?.options) : ''));
  else console.log('WAITING FOR APPROVAL of', sp?.toolName ?? '(tool)', JSON.stringify(sp?.args ?? {}).slice(0, 400), '\n(do NOT approve; the trial stops here)');
}
console.log('DOSS SAYS:\n' + String(d.text ?? '').slice(0, 3000));
