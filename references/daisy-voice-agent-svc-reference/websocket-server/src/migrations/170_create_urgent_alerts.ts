import { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  if (await knex.schema.hasTable('urgent_alerts')) return;
  await knex.schema.createTable('urgent_alerts', (table) => {
    table.uuid('id').primary();
    table
      .uuid('hotel_id')
      .notNullable()
      .references('id')
      .inTable('hotels')
      .onDelete('CASCADE');
    table.uuid('session_id').nullable();
    table
      .uuid('escalation_id')
      .nullable()
      .comment(
        'The written handoff this alert follows; moving it out of OPEN stops the alert',
      );
    table
      .string('status')
      .notNullable()
      .comment('active, acknowledged or stopped');
    table.text('summary').notNullable();
    table.string('guest_name').nullable();
    table.string('room').nullable();
    table.string('callback_number').nullable();
    table
      .boolean('transfer_attempted')
      .notNullable()
      .defaultTo(false)
      .comment('The agent already rang the manager once, live');
    table.integer('round').notNullable().defaultTo(1);
    table
      .integer('step')
      .notNullable()
      .defaultTo(0)
      .comment('Next step of the round to run');
    table.timestamp('next_run_at', { useTz: true }).notNullable();
    table
      .timestamp('lease_until', { useTz: true })
      .nullable()
      .comment('The Daisy task running the alert holds it until then');
    table
      .uuid('lease_owner')
      .nullable()
      .comment('The Daisy task holding the lease; only it saves progress');
    table.timestamp('acknowledged_at', { useTz: true }).nullable();
    table
      .string('acknowledged_by')
      .nullable()
      .comment('Who confirmed: a name, or the last 4 digits of a number');
    table
      .jsonb('attempts')
      .notNullable()
      .defaultTo('[]')
      .comment('Each call and text: when, kind, who (last 4 digits), outcome');
    table.timestamp('created_at', { useTz: true }).notNullable();
    table.timestamp('updated_at', { useTz: true }).notNullable();

    table.index(['status', 'next_run_at']);
    table.index(['hotel_id', 'created_at']);
  });
  // One running alert per conversation, even when the agent reports twice at once.
  await knex.raw(
    "CREATE UNIQUE INDEX urgent_alerts_one_active_per_session ON urgent_alerts (hotel_id, session_id) WHERE status = 'active' AND session_id IS NOT NULL",
  );
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('urgent_alerts');
}
