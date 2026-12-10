import { Knex } from 'knex';

// Per-room-type percentages a StayNTouch winback (ADVP) SMS promised, e.g.
// { "room_types": { "12": 20 } }. Null for other discounts.
export async function up(knex: Knex): Promise<void> {
  const hasColumn = await knex.schema.hasColumn('discount', 'details');
  if (!hasColumn) {
    await knex.schema.alterTable('discount', (table) => {
      table.jsonb('details').nullable();
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  const hasColumn = await knex.schema.hasColumn('discount', 'details');
  if (hasColumn) {
    await knex.schema.alterTable('discount', (table) => {
      table.dropColumn('details');
    });
  }
}
