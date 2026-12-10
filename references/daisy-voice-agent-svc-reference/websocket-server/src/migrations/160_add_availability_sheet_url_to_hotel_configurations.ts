import { Knex } from 'knex';

// Link to the Google Sheet holding a property's opening hours and blocked dates.
// Agents (voice, text, Alfred) copy it into their date-check tool calls.
export async function up(knex: Knex): Promise<void> {
  const hasColumn = await knex.schema.hasColumn(
    'hotel_configurations',
    'availability_sheet_url',
  );
  if (!hasColumn) {
    await knex.schema.alterTable('hotel_configurations', (table) => {
      table.text('availability_sheet_url').nullable();
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  const hasColumn = await knex.schema.hasColumn(
    'hotel_configurations',
    'availability_sheet_url',
  );
  if (hasColumn) {
    await knex.schema.alterTable('hotel_configurations', (table) => {
      table.dropColumn('availability_sheet_url');
    });
  }
}
