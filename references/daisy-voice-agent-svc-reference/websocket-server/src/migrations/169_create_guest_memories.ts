import { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  if (
    !(await knex.schema.hasColumn(
      'hotel_configurations',
      'guest_memory_configuration',
    ))
  ) {
    await knex.schema.alterTable('hotel_configurations', (table) => {
      table.jsonb('guest_memory_configuration').nullable();
    });
  }

  if (await knex.schema.hasTable('guest_memories')) return;
  await knex.schema.createTable('guest_memories', (table) => {
    table.uuid('id').primary();
    table
      .uuid('hotel_id')
      .notNullable()
      .references('id')
      .inTable('hotels')
      .onDelete('CASCADE');
    table
      .string('phone_number')
      .notNullable()
      .comment('Digits only, as sessions.caller_phone_number stores it');
    table.string('first_name').nullable();
    table.string('last_name').nullable();
    table
      .jsonb('contacts')
      .notNullable()
      .defaultTo('[]')
      .comment('Latest conversations first: when, channel and a short summary');
    table.integer('contact_count').notNullable().defaultTo(0);
    table.timestamp('last_contact_at', { useTz: true }).notNullable();
    table.timestamp('created_at', { useTz: true }).notNullable();
    table.timestamp('updated_at', { useTz: true }).notNullable();

    table.unique(['hotel_id', 'phone_number']);
    table.index(['hotel_id', 'last_contact_at']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('guest_memories');
  if (
    await knex.schema.hasColumn(
      'hotel_configurations',
      'guest_memory_configuration',
    )
  ) {
    await knex.schema.alterTable('hotel_configurations', (table) => {
      table.dropColumn('guest_memory_configuration');
    });
  }
}
