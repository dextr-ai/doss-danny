/* global describe, expect, it */
import { GuestVerificationRepository } from '@/repositories/GuestVerificationRepository';
import { installPostgresIntegrationTestContext } from '@/test/db/createPostgresIntegrationTestContext';
import { RESERVATION_FLOW_FIXTURE_IDS } from '@/test/fixtures/reservationFlowFixture';

const HOTEL_ID = RESERVATION_FLOW_FIXTURE_IDS.hotelId;
const SESSION_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_SESSION_ID = '66666666-6666-4666-8666-666666666666';
const RESERVATION_ID = '6098484913491';
const NOW = new Date('2026-11-04T20:00:00Z');
const minutes = (n: number) => new Date(NOW.getTime() + n * 60 * 1000);

function verification(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    hotel_id: HOTEL_ID,
    session_id: SESSION_ID,
    reservation_id: RESERVATION_ID,
    purpose: 'door_code',
    code_hash: 'a'.repeat(64),
    attempts: 0,
    expires_at: minutes(10),
    created_at: NOW,
    ...overrides,
  };
}

describe('GuestVerificationRepository (postgres, real migrations)', () => {
  const ctx = installPostgresIntegrationTestContext();

  it('stores a check and reads it back only for its hotel', async () => {
    const repository = new GuestVerificationRepository(ctx.knex);
    const id = '44444444-4444-4444-8444-444444444444';

    await repository.create(verification(id, { attempts: 1 }));

    const found = await repository.findForHotel(id, HOTEL_ID);
    expect(found).toMatchObject({
      id,
      session_id: SESSION_ID,
      reservation_id: RESERVATION_ID,
      attempts: 1,
      verified_at: null,
    });
    expect(found?.expires_at).toBeInstanceOf(Date);
    expect(
      await repository.findForHotel(id, '55555555-5555-4555-8555-555555555555'),
    ).toBeNull();
  });

  it('counts the codes sent since a time, by reservation or by call, as numbers', async () => {
    const repository = new GuestVerificationRepository(ctx.knex);
    await repository.create(
      verification('44444444-4444-4444-8444-444444444441'),
    );
    await repository.create(
      verification('44444444-4444-4444-8444-444444444442', {
        session_id: OTHER_SESSION_ID,
      }),
    );
    await repository.create(
      verification('44444444-4444-4444-8444-444444444443', {
        created_at: minutes(-120),
      }),
    );
    const since = minutes(-60);

    await expect(
      repository.countSentSince(
        { hotel_id: HOTEL_ID, reservation_id: RESERVATION_ID },
        since,
      ),
    ).resolves.toBe(2);
    await expect(
      repository.countSentSince(
        { hotel_id: HOTEL_ID, session_id: SESSION_ID },
        since,
      ),
    ).resolves.toBe(1);
  });

  it('counts wrong codes up to the limit, and a passed check stays passed', async () => {
    const repository = new GuestVerificationRepository(ctx.knex);
    const id = '44444444-4444-4444-8444-444444444444';
    await repository.create(verification(id));

    await expect(repository.addWrongAttempt(id, 2)).resolves.toBe(true);
    await expect(repository.markVerified(id, NOW, 2)).resolves.toBe(true);
    await expect(repository.markVerified(id, NOW, 2)).resolves.toBe(false);
    await expect(repository.addWrongAttempt(id, 2)).resolves.toBe(false);

    const found = await repository.findForHotel(id, HOTEL_ID);
    expect(found?.attempts).toBe(1);
    expect(found?.verified_at).toBeInstanceOf(Date);
  });

  it('never passes a check that ran out of tries, and reports it as failed', async () => {
    const repository = new GuestVerificationRepository(ctx.knex);
    const id = '44444444-4444-4444-8444-444444444444';
    await repository.create(verification(id));
    const filter = { hotel_id: HOTEL_ID, reservation_id: RESERVATION_ID };

    await expect(
      repository.hasFailedSince(filter, 2, minutes(-60)),
    ).resolves.toBe(false);
    await repository.addWrongAttempt(id, 2);
    await repository.addWrongAttempt(id, 2);

    await expect(repository.addWrongAttempt(id, 2)).resolves.toBe(false);
    await expect(repository.markVerified(id, NOW, 2)).resolves.toBe(false);
    expect((await repository.findForHotel(id, HOTEL_ID))?.attempts).toBe(2);
    await expect(
      repository.hasFailedSince(filter, 2, minutes(-60)),
    ).resolves.toBe(true);
    await expect(
      repository.hasFailedSince(
        { hotel_id: HOTEL_ID, session_id: OTHER_SESSION_ID },
        2,
        minutes(-60),
      ),
    ).resolves.toBe(false);
    await expect(
      repository.hasFailedSince(filter, 2, minutes(1)),
    ).resolves.toBe(false);
  });

  it("finds the call's unpassed checks for a stay, and retires only the ones older than the code kept", async () => {
    const repository = new GuestVerificationRepository(ctx.knex);
    const passed = '44444444-4444-4444-8444-444444444441';
    const older = '44444444-4444-4444-8444-444444444442';
    const kept = '44444444-4444-4444-8444-444444444443';
    const newer = '44444444-4444-4444-8444-444444444445';
    const otherCall = '44444444-4444-4444-8444-444444444444';
    await repository.create(verification(passed, { created_at: minutes(-5) }));
    await repository.create(verification(older, { created_at: minutes(-2) }));
    await repository.create(verification(kept));
    await repository.create(
      verification(newer, { created_at: minutes(1), expires_at: minutes(11) }),
    );
    await repository.create(
      verification(otherCall, { session_id: OTHER_SESSION_ID }),
    );
    await repository.markVerified(passed, NOW, 2);
    const stayOnThisCall = {
      hotel_id: HOTEL_ID,
      session_id: SESSION_ID,
      reservation_id: RESERVATION_ID,
    };

    const unverified = await repository.findUnverifiedSince(
      stayOnThisCall,
      minutes(-60),
    );
    expect(unverified.map((row) => row.id).sort()).toEqual(
      [older, kept, newer].sort(),
    );

    await repository.expireOpenOlderThan(
      stayOnThisCall,
      { id: kept, created_at: NOW },
      NOW,
    );

    const expiresAt = async (id: string) =>
      (await repository.findForHotel(id, HOTEL_ID))?.expires_at.getTime();
    expect(await expiresAt(older)).toBe(NOW.getTime());
    expect(await expiresAt(kept)).toBe(minutes(10).getTime());
    expect(await expiresAt(newer)).toBe(minutes(11).getTime());
    expect(await expiresAt(otherCall)).toBe(minutes(10).getTime());
    expect(await expiresAt(passed)).toBe(minutes(10).getTime());
  });

  it('expires several checks at once, and nothing for an empty list', async () => {
    const repository = new GuestVerificationRepository(ctx.knex);
    const ids = [
      '44444444-4444-4444-8444-444444444441',
      '44444444-4444-4444-8444-444444444442',
    ];
    for (const id of ids) await repository.create(verification(id));

    await repository.expire([], NOW);
    await repository.expire(ids, NOW);

    for (const id of ids) {
      expect(
        (await repository.findForHotel(id, HOTEL_ID))?.expires_at.getTime(),
      ).toBe(NOW.getTime());
    }
  });

  it('only accepts checks for a hotel that exists, with no cascade on delete', async () => {
    const repository = new GuestVerificationRepository(ctx.knex);

    await expect(
      repository.create(
        verification('44444444-4444-4444-8444-444444444444', {
          hotel_id: '55555555-5555-4555-8555-555555555555',
        }),
      ),
    ).rejects.toThrow(/foreign key/i);
    const [constraint] = (
      await ctx.knex.raw(
        `select confdeltype from pg_constraint where conrelid = 'guest_verifications'::regclass and contype = 'f'`,
      )
    ).rows;
    // 'a' = NO ACTION, as for every foreign key since migration 078.
    expect(constraint.confdeltype).toBe('a');
  });
});
