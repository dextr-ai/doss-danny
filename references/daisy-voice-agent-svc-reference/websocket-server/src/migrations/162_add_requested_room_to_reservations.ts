import { Knex } from 'knex';

const COLUMNS = ['requested_room_id', 'requested_room_name'] as const;

export async function up(knex: Knex): Promise<void> {
  for (const column of COLUMNS) {
    const hasColumn = await knex.schema.hasColumn('reservations', column);
    if (!hasColumn) {
      await knex.schema.alterTable('reservations', (table) => {
        table.string(column).nullable();
      });
    }
  }
}

export async function down(knex: Knex): Promise<void> {
  for (const column of COLUMNS) {
    const hasColumn = await knex.schema.hasColumn('reservations', column);
    if (hasColumn) {
      await knex.schema.alterTable('reservations', (table) => {
        table.dropColumn(column);
      });
    }
  }
}
