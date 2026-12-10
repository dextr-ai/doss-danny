// Post-call processing: store Vapi's end-of-call report, then extract a short summary,
// intent and outcome. This is the history caller personalization reads.
import { Agent } from '@mastra/core/agent';
import { z } from 'zod';
import type { Client } from '@libsql/client';
import { model } from '../platform.js';
import type { CallReport } from './vapi.js';
import { phoneKey } from '../phone.js';

export const CallSummarySchema = z.object({
  summary: z
    .string()
    .describe('One short sentence (max 25 words), past tense: what the caller wanted and what happened. Refer to them as "the caller" or "they". No phone numbers or card details.'),
  // Same categories as the Dextr dashboard (Call Insights), plus complaint/other.
  intent: z
    .enum(['new_reservation', 'modify_reservation', 'cancellation', 'enquiry', 'callback', 'complaint', 'other'])
    .describe('new_reservation: wants to book a stay; modify_reservation: change an existing booking; cancellation; enquiry: questions about the property, prices or availability without booking intent; callback: wants a person to call them back / leave a message'),
  outcome: z.enum(['booked', 'quoted_no_booking', 'message_taken', 'answered', 'dropped', 'other']),
  no_booking_reason: z
    .enum(['price', 'no_availability', 'just_browsing', 'policy', 'needs_person', 'other'])
    .nullable()
    .describe('Only when the caller asked about a stay but did not book'),
  guest_name: z.string().nullable().describe('Caller full name only if they clearly said it on the call, spelled as confirmed; else null'),
});
export type CallSummary = z.infer<typeof CallSummarySchema>;

const summarizer = new Agent({
  id: 'call-summarizer',
  name: 'Call summarizer',
  instructions:
    'You read transcripts of hotel phone calls between an AI receptionist ("AI") and a caller ("User") and fill in the requested fields. Be factual; use only what the transcript says. Never infer gender from a name or voice: refer to the caller as "the caller" or "they".',
  // Override with CALL_SUMMARY_MODEL (provider/model) to use a cheaper model for this extraction.
  model: model(() => (process.env.CALL_SUMMARY_MODEL as `${string}/${string}` | undefined) ?? 'anthropic/claude-opus-5-5'),
});

/** Calls with fewer than two exchanged lines have nothing worth summarising. */
export const hasConversation = (transcript: string) => transcript.split('\n').filter((l) => /^(AI|User|bot|user):/i.test(l.trim())).length >= 2;

export async function summarizeTranscript(transcript: string): Promise<CallSummary> {
  const res = await summarizer.generate(`Transcript:\n\n${transcript.slice(0, 40_000)}`, {
    structuredOutput: { schema: CallSummarySchema, errorStrategy: 'strict' },
  });
  return res.object;
}

/** Stores the report. Idempotent on call id (Vapi may retry). */
export async function recordCall(db: Client, hotel: string, r: CallReport): Promise<void> {
  await db.execute({
    sql: `INSERT INTO calls (id, hotel, phone, phone_key, started_at, ended_at, ended_reason, duration_s, cost, transcript)
          VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`,
    args: [r.callId, hotel, r.callerPhone ?? null, phoneKey(r.callerPhone), r.startedAt ?? null, r.endedAt ?? null, r.endedReason ?? null, r.durationSeconds ?? null, r.cost ?? null, r.transcript],
  });
}

export async function saveSummary(db: Client, callId: string, s: CallSummary): Promise<void> {
  await db.execute({
    sql: `UPDATE calls SET summary = ?, intent = ?, outcome = ?, no_booking_reason = ?, guest_name = ?, summarized_at = datetime('now') WHERE id = ?`,
    args: [s.summary.slice(0, 500), s.intent, s.outcome, s.no_booking_reason, s.guest_name?.slice(0, 80) ?? null, callId],
  });
}

const MAX_ATTEMPTS = 3;
const STALE_CLAIM_MINUTES = 10;

/**
 * Claims a call for summarising. Free if never claimed, or if a previous claim is older than
 * STALE_CLAIM_MINUTES (the process died mid-summary). Gives up after MAX_ATTEMPTS.
 */
async function claim(db: Client, callId: string): Promise<boolean> {
  const res = await db.execute({
    sql: `UPDATE calls SET summarized_at = 'pending:' || datetime('now'), summary_attempts = summary_attempts + 1
          WHERE id = ? AND summary IS NULL AND summary_attempts < ?
            AND (summarized_at IS NULL OR (summarized_at LIKE 'pending:%' AND datetime(substr(summarized_at, 9)) < datetime('now', ?)))`,
    args: [callId, MAX_ATTEMPTS, `-${STALE_CLAIM_MINUTES} minutes`],
  });
  return res.rowsAffected > 0;
}

async function summarizeClaimed(db: Client, callId: string, transcript: string, summarize: typeof summarizeTranscript) {
  try {
    await saveSummary(db, callId, await summarize(transcript));
  } catch (e) {
    await db.execute({ sql: `UPDATE calls SET summarized_at = NULL WHERE id = ?`, args: [callId] }); // release for the sweep
    throw e;
  }
}

/** Summarises one stored call if it needs it and nobody else is on it. */
export async function summarizeCall(db: Client, callId: string, transcript: string, summarize = summarizeTranscript): Promise<void> {
  if (!hasConversation(transcript) || !(await claim(db, callId))) return;
  await summarizeClaimed(db, callId, transcript, summarize);
}

/** Post-call pipeline for one report. The route awaits recordCall and runs the summary in the background. */
export async function processEndOfCall(db: Client, hotel: string, r: CallReport, summarize = summarizeTranscript): Promise<void> {
  await recordCall(db, hotel, r);
  await summarizeCall(db, r.callId, r.transcript, summarize);
}

/**
 * Picks up calls that never got summarised (model error, crash, restart) and retries them.
 * Safe to run any time, from several places: claims prevent double work.
 */
export async function sweepUnsummarized(db: Client, summarize = summarizeTranscript, limit = 20): Promise<number> {
  const rows = await db.execute({
    sql: `SELECT id, transcript FROM calls WHERE summary IS NULL AND summary_attempts < ? AND transcript IS NOT NULL
          ORDER BY datetime(created_at) DESC LIMIT ?`,
    args: [MAX_ATTEMPTS, limit],
  });
  let done = 0;
  for (const row of rows.rows) {
    try {
      await summarizeCall(db, String(row.id), String(row.transcript), summarize);
      done++;
    } catch (e) {
      console.error(`[danny] summary retry failed for ${row.id}`, e);
    }
  }
  return done;
}

/**
 * Enforces a hotel's retention window: deletes call records (transcripts, summaries) older than
 * it, and unlinks older bookings and messages from the caller's number so they no longer feed history.
 */
export async function purgeExpired(db: Client, hotel: string, retentionDays: number): Promise<void> {
  const since = `-${retentionDays} days`;
  await db.batch([
    { sql: `DELETE FROM calls WHERE hotel = ? AND datetime(COALESCE(started_at, created_at)) < datetime('now', ?)`, args: [hotel, since] },
    { sql: `UPDATE bookings SET phone_key = NULL WHERE hotel = ? AND datetime(created_at) < datetime('now', ?)`, args: [hotel, since] },
    { sql: `UPDATE messages SET phone_key = NULL WHERE hotel = ? AND datetime(created_at) < datetime('now', ?)`, args: [hotel, since] },
  ]);
}
