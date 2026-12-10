import { EscalationStatus } from '@/dtos/enum/EscalationStatus';
import { EscalationRepository } from '@/repositories/EscalationRepository';
import { installPgMemTestContext } from '@/test/db/createPgMemTestContext';
import { RESERVATION_FLOW_FIXTURE_IDS } from '@/test/fixtures/reservationFlowFixture';

const { hotelId } = RESERVATION_FLOW_FIXTURE_IDS;
const LEASE_MS = 120000;

describe('EscalationRepository.transitionStatus (pg-mem)', () => {
  const ctx = installPgMemTestContext();

  async function createEscalation(repository: EscalationRepository) {
    return repository.create({
      full_name: 'Jane Guest',
      phone_number: 'thread-1',
      message: 'Late checkout?',
      hotel_id: hotelId,
      status: EscalationStatus.OPEN,
      session_id: '44444444-4444-4444-4444-444444444444',
    });
  }

  it('moves an escalation that is in one of the allowed states', async () => {
    const repository = new EscalationRepository(ctx.knex);
    const { id } = await createEscalation(repository);

    const claimed = await repository.transitionStatus(
      id,
      [EscalationStatus.OPEN],
      EscalationStatus.IN_PROGRESS,
    );

    expect(claimed?.status).toBe(EscalationStatus.IN_PROGRESS);
    expect((await repository.findById(id))?.status).toBe(
      EscalationStatus.IN_PROGRESS,
    );
  });

  it('refuses an escalation that is not in an allowed state and leaves it untouched', async () => {
    const repository = new EscalationRepository(ctx.knex);
    const { id } = await createEscalation(repository);
    await repository.transitionStatus(
      id,
      [EscalationStatus.OPEN],
      EscalationStatus.DONE,
    );

    const second = await repository.transitionStatus(
      id,
      [EscalationStatus.OPEN],
      EscalationStatus.IN_PROGRESS,
    );

    expect(second).toBeNull();
    expect((await repository.findById(id))?.status).toBe(EscalationStatus.DONE);
  });

  it('lets only one of two concurrent claims win', async () => {
    const repository = new EscalationRepository(ctx.knex);
    const { id } = await createEscalation(repository);

    const results = await Promise.all([
      repository.transitionStatus(
        id,
        [EscalationStatus.OPEN],
        EscalationStatus.IN_PROGRESS,
      ),
      repository.transitionStatus(
        id,
        [EscalationStatus.OPEN],
        EscalationStatus.DONE,
      ),
    ]);

    expect(results.filter((result) => result !== null)).toHaveLength(1);
  });

  it('does not reclaim a fresh IN_PROGRESS claim', async () => {
    const repository = new EscalationRepository(ctx.knex);
    const { id } = await createEscalation(repository);
    await repository.transitionStatus(
      id,
      [EscalationStatus.OPEN],
      EscalationStatus.IN_PROGRESS,
    );

    const reclaimed = await repository.transitionStatus(
      id,
      [EscalationStatus.OPEN],
      EscalationStatus.IN_PROGRESS,
      new Date(Date.now() - LEASE_MS),
    );

    expect(reclaimed).toBeNull();
  });

  it('reclaims an IN_PROGRESS claim that has gone stale', async () => {
    const repository = new EscalationRepository(ctx.knex);
    const { id } = await createEscalation(repository);
    await repository.transitionStatus(
      id,
      [EscalationStatus.OPEN],
      EscalationStatus.IN_PROGRESS,
    );
    await ctx
      .knex('escalations')
      .where({ id })
      .update({ updated_at: new Date(Date.now() - 2 * LEASE_MS) });

    const reclaimed = await repository.transitionStatus(
      id,
      [EscalationStatus.OPEN],
      EscalationStatus.IN_PROGRESS,
      new Date(Date.now() - LEASE_MS),
    );

    expect(reclaimed?.status).toBe(EscalationStatus.IN_PROGRESS);
  });

  it('never reclaims a DONE escalation, however old', async () => {
    const repository = new EscalationRepository(ctx.knex);
    const { id } = await createEscalation(repository);
    await repository.transitionStatus(
      id,
      [EscalationStatus.OPEN],
      EscalationStatus.DONE,
    );
    await ctx
      .knex('escalations')
      .where({ id })
      .update({ updated_at: new Date(Date.now() - 2 * LEASE_MS) });

    const reclaimed = await repository.transitionStatus(
      id,
      [EscalationStatus.OPEN],
      EscalationStatus.IN_PROGRESS,
      new Date(Date.now() - LEASE_MS),
    );

    expect(reclaimed).toBeNull();
  });
});
