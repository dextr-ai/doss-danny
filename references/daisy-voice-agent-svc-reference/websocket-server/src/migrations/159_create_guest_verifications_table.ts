import { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  if (await knex.schema.hasTable('guest_verifications')) return;
  await knex.schema.createTable('guest_verifications', (table) => {
    table.uuid('id').primary();
    table.uuid('hotel_id').notNullable().references('id').inTable('hotels');
    table
      .uuid('session_id')
      .notNullable()
      .comment('The call the code was sent on; only that call can use it');
    table
      .string('reservation_id')
      .notNullable()
      .comment('Cloudbeds reservation id the code was sent for');
    table
      .string('code_hash')
      .notNullable()
      .comment('HMAC-SHA256 of the id and the code, never the code itself');
    table.integer('attempts').notNullable().defaultTo(0);
    table.timestamp('expires_at').notNullable();
    table.timestamp('verified_at').nullable();
    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());

    table.index(['hotel_id', 'reservation_id', 'created_at']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('guest_verifications');
}
