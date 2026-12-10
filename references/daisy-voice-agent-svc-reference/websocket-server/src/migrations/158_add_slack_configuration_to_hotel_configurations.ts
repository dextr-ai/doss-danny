import { Knex } from 'knex';

const TEAM_ID_INDEX = 'idx_hotel_configurations_slack_team_id';

// Slack workspace a hotel installed the Daisy bot into. The index serves the
// team-id lookup done when Slack reports an uninstall or a revoked token.
export async function up(knex: Knex): Promise<void> {
  const hasColumn = await knex.schema.hasColumn(
    'hotel_configurations',
    'slack_configuration',
  );
  if (!hasColumn) {
    await knex.schema.alterTable('hotel_configurations', (table) => {
      table.jsonb('slack_configuration').nullable();
    });
  }
  await knex.raw(
    `CREATE INDEX IF NOT EXISTS ${TEAM_ID_INDEX} ON hotel_configurations ((slack_configuration->>'teamId'))`,
  );
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`DROP INDEX IF EXISTS ${TEAM_ID_INDEX}`);
  const hasColumn = await knex.schema.hasColumn(
    'hotel_configurations',
    'slack_configuration',
  );
  if (hasColumn) {
    await knex.schema.alterTable('hotel_configurations', (table) => {
      table.dropColumn('slack_configuration');
    });
  }
}
