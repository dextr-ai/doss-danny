import { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  if (await knex.schema.hasColumn('guest_verifications', 'purpose')) return;
  await knex.schema.alterTable('guest_verifications', (table) => {
    table
      .string('purpose')
      .notNullable()
      .defaultTo('door_code')
      .comment(
        'What the check is for: door_code, invoice or verify. A verify check never opens a door code or invoice',
      );
  });
}

export async function down(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasColumn('guest_verifications', 'purpose'))) return;
  await knex.schema.alterTable('guest_verifications', (table) => {
    table.dropColumn('purpose');
  });
}
