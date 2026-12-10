import { HotelConfigurationRepository } from '@/repositories/HotelConfigurationRepository';
import { HotelRepository } from '@/repositories/HotelRepository';
import { DbSlackTokenResolver } from '@/services/slack/slackTokenResolver';
import { installPgMemTestContext } from '@/test/db/createPgMemTestContext';
import { RESERVATION_FLOW_FIXTURE_IDS } from '@/test/fixtures/reservationFlowFixture';
import { SlackConfiguration } from '@/types/hotelConfiguration';
import { encrypt } from '@/utils/encryption';

const { hotelId } = RESERVATION_FLOW_FIXTURE_IDS;

function install(
  overrides: Partial<SlackConfiguration> = {},
): SlackConfiguration {
  return {
    botToken: encrypt('xoxb-secret'),
    teamId: 'T1',
    teamName: 'Hotel Workspace',
    botUserId: 'UBOT',
    scopes: ['chat:write'],
    installedAt: '2026-10-29T10:00:00.000Z',
    ...overrides,
  };
}

describe('HotelConfigurationRepository Slack install (pg-mem)', () => {
  const ctx = installPgMemTestContext();

  it('has no install until one is saved', async () => {
    const repository = new HotelConfigurationRepository(ctx.knex);

    expect(
      await repository.findSlackConfigurationByHotelId(hotelId),
    ).toBeNull();
    expect(await repository.findHotelIdsBySlackTeamId('T1')).toEqual([]);
  });

  it('saves the install and reads it back with the token still encrypted', async () => {
    const repository = new HotelConfigurationRepository(ctx.knex);

    expect(await repository.saveSlackConfiguration(hotelId, install())).toBe(1);

    const found = await repository.findSlackConfigurationByHotelId(hotelId);
    expect(found).toMatchObject({
      teamId: 'T1',
      teamName: 'Hotel Workspace',
      botUserId: 'UBOT',
      disabledAt: null,
    });
    expect(found!.botToken).not.toContain('xoxb-secret');
    expect(await repository.findHotelIdsBySlackTeamId('T1')).toEqual([hotelId]);
    expect(await repository.findHotelIdsBySlackTeamId('T2')).toEqual([]);
  });

  it('enables the install again when it is reinstalled', async () => {
    const repository = new HotelConfigurationRepository(ctx.knex);
    await repository.saveSlackConfiguration(hotelId, install());
    await repository.setSlackDisabledAtByTeamId('T1', new Date());

    await repository.saveSlackConfiguration(
      hotelId,
      install({ teamId: 'T2', disabledAt: '2026-01-01T00:00:00.000Z' }),
    );

    expect(
      await repository.findSlackConfigurationByHotelId(hotelId),
    ).toMatchObject({
      teamId: 'T2',
      disabledAt: null,
    });
  });

  it('disables every hotel of the workspace and keeps the rest of the install', async () => {
    const repository = new HotelConfigurationRepository(ctx.knex);
    await repository.saveSlackConfiguration(hotelId, install());
    const disabledAt = new Date('2026-10-30T08:00:00.000Z');

    expect(await repository.setSlackDisabledAtByTeamId('T1', disabledAt)).toBe(
      1,
    );
    expect(
      await repository.setSlackDisabledAtByTeamId('TOTHER', disabledAt),
    ).toBe(0);

    expect(
      await repository.findSlackConfigurationByHotelId(hotelId),
    ).toMatchObject({
      teamId: 'T1',
      botUserId: 'UBOT',
      scopes: ['chat:write'],
      disabledAt: disabledAt.toISOString(),
    });
  });
});

describe('DbSlackTokenResolver (pg-mem)', () => {
  const ctx = installPgMemTestContext();
  const CHANNEL = 'C0CHECKIN';

  async function setup(now: () => number = Date.now) {
    const hotels = new HotelRepository(ctx.knex);
    const installs = new HotelConfigurationRepository(ctx.knex);
    await ctx.knex('hotels').where({ id: hotelId }).update({
      notification_type: 'slack',
      telegram_check_in_group_id: CHANNEL,
    });
    return {
      installs,
      resolver: new DbSlackTokenResolver(hotels, installs, now),
    };
  }

  it('finds nothing for a channel of a hotel without an install', async () => {
    const { resolver } = await setup();

    expect(await resolver.lookup(CHANNEL)).toBeNull();
    expect(await resolver.lookup('CUNKNOWN')).toBeNull();
    await expect(resolver.resolveByChannel(CHANNEL)).rejects.toThrow(
      /No Slack install found/,
    );
  });

  it('decrypts the bot token of the hotel that owns the channel', async () => {
    const { resolver, installs } = await setup();
    await installs.saveSlackConfiguration(hotelId, install());

    const found = await resolver.resolveByChannel(CHANNEL);

    expect(found).toMatchObject({
      botToken: 'xoxb-secret',
      teamId: 'T1',
      botUserId: 'UBOT',
      disabled: false,
    });
    expect(found.hotel.id).toBe(hotelId);
  });

  it('caches an install for 60 seconds and forgets it on clearCache', async () => {
    let now = 1_000_000;
    const { resolver, installs } = await setup(() => now);
    await installs.saveSlackConfiguration(hotelId, install());
    await resolver.lookup(CHANNEL);

    await installs.saveSlackConfiguration(
      hotelId,
      install({ botToken: encrypt('xoxb-rotated') }),
    );
    expect((await resolver.lookup(CHANNEL))!.botToken).toBe('xoxb-secret');

    now += 61_000;
    expect((await resolver.lookup(CHANNEL))!.botToken).toBe('xoxb-rotated');

    await installs.saveSlackConfiguration(
      hotelId,
      install({ botToken: encrypt('xoxb-third') }),
    );
    resolver.clearCache();
    expect((await resolver.lookup(CHANNEL))!.botToken).toBe('xoxb-third');
  });

  it('refuses a disabled install after markDisabled', async () => {
    const { resolver, installs } = await setup();
    await installs.saveSlackConfiguration(hotelId, install());

    await resolver.markDisabled(CHANNEL);

    await expect(resolver.resolveByChannel(CHANNEL)).rejects.toThrow(
      /disabled/,
    );
    expect(await resolver.lookupByTeam('T1')).toBeNull();
  });

  it('finds the workspace bot without a hotel owning the channel', async () => {
    const { resolver, installs } = await setup();
    await installs.saveSlackConfiguration(hotelId, install());

    expect(await resolver.lookupByTeam('T1')).toEqual({
      botToken: 'xoxb-secret',
      teamId: 'T1',
      botUserId: 'UBOT',
      disabled: false,
    });
    expect(await resolver.lookupByTeam('T2')).toBeNull();
  });
});
