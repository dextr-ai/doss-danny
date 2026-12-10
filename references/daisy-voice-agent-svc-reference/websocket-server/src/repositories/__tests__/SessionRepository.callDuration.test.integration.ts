/* global describe, expect, it */
import { SessionRepository } from '@/repositories/SessionRepository';
import { installPostgresIntegrationTestContext } from '@/test/db/createPostgresIntegrationTestContext';
import { RESERVATION_FLOW_FIXTURE_IDS } from '@/test/fixtures/reservationFlowFixture';

const HOTEL_ID = RESERVATION_FLOW_FIXTURE_IDS.hotelId;
const START = new Date('2026-11-04T10:00:00Z');

describe('SessionRepository.getSessionsSummaryByHotelId (postgres, real migrations)', () => {
  const ctx = installPostgresIntegrationTestContext();

  async function seedCall(durationSeconds: number) {
    const [session] = await ctx
      .knex('sessions')
      .insert({
        hotel_id: HOTEL_ID,
        caller_phone_number: '+15551234567',
        assistant_phone_number: '+15557654321',
        session_type: 'CALL',
        created_at: START,
      })
      .returning('id');
    await ctx.knex('conversations').insert({
      conversation_session_id: session.id,
      hotel_id: HOTEL_ID,
      phone_number: '+15551234567',
      started_at: START,
      ended_at: new Date(START.getTime() + durationSeconds * 1000),
    });
  }

  it('sums per-session durations rounded up to whole minutes, and the raw total', async () => {
    await seedCall(45);
    await seedCall(75);
    await seedCall(60);
    await seedCall(0);

    const summary = await new SessionRepository(
      ctx.knex,
    ).getSessionsSummaryByHotelId(
      HOTEL_ID,
      new Date('2026-11-04T00:00:00Z'),
      new Date('2026-11-05T00:00:00Z'),
    );

    expect(summary).toEqual({
      total_conversations: 4,
      total_duration: 60 + 120 + 60 + 0,
      total_raw_duration: 45 + 75 + 60 + 0,
    });
  });
});
