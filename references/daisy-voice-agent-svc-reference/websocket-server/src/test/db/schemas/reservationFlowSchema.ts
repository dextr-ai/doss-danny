import { Knex } from 'knex';

function uuidPrimary(table: Knex.CreateTableBuilder, knex: Knex): void {
  table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
}

export async function applyReservationFlowSchema(knex: Knex): Promise<void> {
  await knex.schema.createTable('hotels', (table) => {
    uuidPrimary(table, knex);
    table.string('name').notNullable();
    table.bigInteger('business_id').notNullable();
    table.string('pms_provider');
    table.string('payment_provider');
    table.string('telegram_check_in_group_id');
    table.string('telegram_alerts_group_id');
    table.string('timezone');
    table.string('assistant_phone_number');
    table.string('country');
    table.string('url');
    table.string('sms_number');
    table.string('internal_phone_number');
    table.text('address');
    table.string('image_url');
    table.string('currency');
    table.string('telegram_transcript_group_id');
    table.string('notification_type').notNullable().defaultTo('telegram');
    table.timestamp('created_at', { useTz: false });
    table.timestamp('updated_at', { useTz: false });
    table.timestamp('deleted_at', { useTz: false });
  });

  await knex.schema.createTable('customers', (table) => {
    uuidPrimary(table, knex);
    table.uuid('hotel_id').notNullable();
    table.string('first_name');
    table.string('last_name');
    table.string('phone_number');
    table.string('email');
    table.string('payment_provider_customer_id');
    table.text('signature');
    table.text('device_details');
    table.text('card_metadata');
    table.timestamp('created_at', { useTz: false });
    table.timestamp('updated_at', { useTz: false });
  });

  await knex.schema.createTable('reservations', (table) => {
    uuidPrimary(table, knex);
    table.bigInteger('business_id').notNullable();
    table.uuid('hotel_id').notNullable();
    table.string('booking_id').notNullable();
    table.string('status').notNullable();
    table.string('previous_status');
    table.string('payment_status');
    table.date('check_in').notNullable();
    table.date('check_out').notNullable();
    table.integer('room_id');
    table.string('room_type');
    table.integer('num_adults').notNullable();
    table.integer('num_children').notNullable();
    table.integer('num_pets');
    table.uuid('customer_id').notNullable();
    table.string('phone_number').notNullable();
    table.string('pms_provider');
    table.text('notes_from_partner');
    table.text('customer_special_request');
    table.uuid('session_id');
    table.string('external_id');
    table.string('external_public_id');
    table.string('type');
    table.text('auto_charge');
    table.boolean('onboarding_sms_sent');
    table.string('rate_code');
    table.string('requested_room_id');
    table.string('requested_room_name');
    table.string('source').notNullable();
    table.timestamp('pms_booking_claimed_at', { useTz: false });
    table.timestamp('created_at', { useTz: false });
    table.timestamp('updated_at', { useTz: false });
  });

  await knex.schema.createTable('payments', (table) => {
    uuidPrimary(table, knex);
    table.uuid('hotel_id');
    table.string('booking_confirmation_id');
    table.string('payment_status');
    table.string('payment_link');
    table.string('payment_link_id');
    table.string('amount_charged');
    table.string('currency');
    table.integer('notification_count');
    table.string('payment_provider');
    table.string('amount_refunded');
    table.text('metadata');
    table.boolean('payment_link_disabled');
    table.timestamp('created_at', { useTz: false });
    table.timestamp('updated_at', { useTz: false });
  });

  await knex.schema.createTable('payment_reservations', (table) => {
    uuidPrimary(table, knex);
    table.uuid('payment_id').notNullable();
    table.uuid('reservation_id').notNullable();
    table.timestamp('created_at', { useTz: false });
    table.timestamp('updated_at', { useTz: false });
  });

  await knex.schema.createTable('hotel_configurations', (table) => {
    uuidPrimary(table, knex);
    table.uuid('hotel_id');
    table.text('last_daily_message');
    table.text('discount_settings');
    table.text('cancellation_policy');
    table.text('platform_fee_settings');
    table.boolean('sms_agent_enabled');
    table.boolean('enable_manager_barge_in');
    table.integer('manager_routing_timeout_seconds');
    table.text('payment_configuration');
    table.text('same_day_booking_configuration');
    table.text('onboarding_sms_configuration');
    table.text('terms_and_policy_config');
    table.text('check_in_check_out_configuration');
    table.boolean('negative_sentiment_followup_enabled');
    table.string('processing_fee_percentage');
    table.text('transcript_agent_url');
    table.text('escalation_agent_url');
    table.text('availability_sheet_url');
    table.jsonb('addon_modification_allowlist');
    table.text('pet_policy_configuration');
    table.jsonb('followup_payment_link_configuration');
    table.text('twilio_configuration');
    table.boolean('use_default_sms_number');
    table.text('payment_account_id');
    table.jsonb('threeDS_config');
    table.jsonb('door_lock_config');
    table.jsonb('call_forwarding_configuration');
    table.jsonb('cross_sell_configuration');
    table.jsonb('external_auth_config');
    table.jsonb('slack_configuration');
    table.jsonb('escalation_report_configuration');
    table.jsonb('rate_code_config');
    table.jsonb('payment_link_expiry_notification');
    table.jsonb('message_email_copy');
    table.jsonb('guest_memory_configuration');
    table.timestamp('created_at', { useTz: false });
    table.timestamp('updated_at', { useTz: false });
    table.timestamp('deleted_at', { useTz: false });
  });

  await knex.schema.createTable('channels', (table) => {
    uuidPrimary(table, knex);
    table.uuid('hotel_id');
    table.string('check_in_group_id');
    table.string('alerts_group_id');
    table.string('transcript_group_id');
    table.string('type');
    table.timestamp('created_at', { useTz: false });
    table.timestamp('updated_at', { useTz: false });
    table.timestamp('deleted_at', { useTz: false });
  });

  await knex.schema.createTable('address', (table) => {
    uuidPrimary(table, knex);
    table.uuid('customer_id');
    table.string('state_or_province');
    table.string('postal_code');
    table.string('country');
    table.string('address_first_line');
    table.string('city');
    table.string('address_type');
    table.timestamp('created_at', { useTz: false });
    table.timestamp('updated_at', { useTz: false });
  });

  await knex.schema.createTable('quotes', (table) => {
    uuidPrimary(table, knex);
    table.uuid('reservation_id');
    table.float('base_rate');
    table.float('taxes');
    table.float('fees');
    table.float('amount_charged');
    table.text('quote_object');
    table.text('platform_pricing');
    table.timestamp('created_at', { useTz: false });
    table.timestamp('updated_at', { useTz: false });
  });

  await knex.schema.createTable('discount', (table) => {
    uuidPrimary(table, knex);
    table.string('phone_number');
    table.uuid('reservation_id');
    table.string('value');
    table.string('type');
    table.uuid('hotel_id');
    table.integer('expiry_days');
    table.text('note');
    table.timestamp('created_at', { useTz: false });
    table.timestamp('updated_at', { useTz: false });
  });

  await knex.schema.createTable('booking_reviews', (table) => {
    uuidPrimary(table, knex);
    table.string('reservation_review_id', 64).notNullable().unique();
    table.string('booking_id', 32).notNullable();
    table.uuid('hotel_id').notNullable();
    table.timestamp('created_at', { useTz: false });
  });

  await knex.schema.createTable('escalations', (table) => {
    uuidPrimary(table, knex);
    table.string('phone_number').notNullable();
    table.string('full_name');
    table.text('message').notNullable();
    table.uuid('hotel_id').notNullable();
    table.uuid('session_id');
    table.string('status').defaultTo('OPEN');
    table.string('external_message_id');
    table.integer('reminder_count');
    table.timestamp('created_at', { useTz: false });
    table.timestamp('updated_at', { useTz: false });
  });

  await knex.schema.createTable('teams_conversation_references', (table) => {
    table.string('channel_id').primary();
    table.string('tenant_id').notNullable();
    table.text('service_url').notNullable();
    table.string('team_id').nullable();
    table.string('bot_id').notNullable();
    table.timestamp('created_at', { useTz: false });
    table.timestamp('updated_at', { useTz: false });
  });

  await knex.schema.createTable('chat_outbound_messages', (table) => {
    uuidPrimary(table, knex);
    table.string('provider').notNullable();
    table.string('channel_id').notNullable();
    table.string('message_id').notNullable();
    table.text('text').notNullable();
    table.timestamp('created_at', { useTz: false });
    table.unique(['provider', 'channel_id', 'message_id']);
  });

  // Defaults as in migrations 011, 026, 119 and 126.
  await knex.schema.createTable('sessions', (table) => {
    uuidPrimary(table, knex);
    table.string('external_provider_id');
    table.string('caller_phone_number').notNullable();
    table.string('assistant_phone_number').notNullable();
    table.string('session_status').defaultTo('in-progress');
    table.string('session_type').notNullable().defaultTo('CALL');
    table.uuid('hotel_id').notNullable();
    // knex's jsonb() maps to text in pg-mem, which breaks the ->> operator.
    table.specificType('metadata', 'jsonb');
    table.string('chat_routing_mode', 10).notNullable().defaultTo('AI');
    table.timestamp('chat_routing_updated_at', { useTz: false });
    table.timestamp('last_messaged_at', { useTz: false });
    table.boolean('has_unread_messages').notNullable().defaultTo(false);
    table.timestamp('created_at', { useTz: false });
    table.timestamp('updated_at', { useTz: false });
  });

  await knex.schema.createTable('guest_memories', (table) => {
    table.uuid('id').primary();
    table.uuid('hotel_id').notNullable();
    table.string('phone_number').notNullable();
    table.string('first_name').nullable();
    table.string('last_name').nullable();
    table.jsonb('contacts').notNullable();
    table.integer('contact_count').notNullable().defaultTo(0);
    table.timestamp('last_contact_at', { useTz: true }).notNullable();
    table.timestamp('created_at', { useTz: true }).notNullable();
    table.timestamp('updated_at', { useTz: true }).notNullable();
    table.unique(['hotel_id', 'phone_number']);
  });

  await knex.schema.createTable('guest_verifications', (table) => {
    table.uuid('id').primary();
    table.uuid('hotel_id').notNullable();
    table.uuid('session_id').notNullable();
    table.string('reservation_id').notNullable();
    table.string('purpose').notNullable().defaultTo('door_code');
    table.string('code_hash').notNullable();
    table.integer('attempts').notNullable().defaultTo(0);
    table.timestamp('expires_at', { useTz: false }).notNullable();
    table.timestamp('verified_at', { useTz: false }).nullable();
    table.timestamp('created_at', { useTz: false }).notNullable();
  });

  await knex.schema.createTable('conversations', (table) => {
    uuidPrimary(table, knex);
    table.string('phone_number').notNullable();
    table.uuid('hotel_id').notNullable();
    table.timestamp('started_at').notNullable();
    table.timestamp('ended_at');
    table.float('cost');
    table.text('cost_details');
    table.string('recording_url');
    table.text('summary');
    table.text('metadata');
    table.string('intent');
    table.uuid('conversation_session_id');
    table.timestamp('created_at', { useTz: false });
    table.timestamp('updated_at', { useTz: false });
  });

  await knex.schema.createTable('conversation_messages', (table) => {
    uuidPrimary(table, knex);
    table.uuid('conversation_id').notNullable();
    table.text('role').notNullable();
    table.text('message');
    table.timestamp('timestamp', { useTz: false }).notNullable();
    table.text('tool_calls');
    table.text('tool_call_name');
    table.text('tool_call_results');
    table.timestamp('created_at', { useTz: false });
    table.timestamp('updated_at', { useTz: false });
  });
}
