import { Knex } from 'knex';

// conversation_messages has ~1M rows in prod; CONCURRENTLY keeps call and SMS writes flowing while the
// index builds, and Postgres doesn't allow it inside a transaction.
export const config = { transaction: false };

/**
 * The schema and validity of the table's index of that name, if it has one. The table is found
 * through search_path, as CREATE INDEX finds it, and an index is always in its table's schema:
 * current_schema() can be another one (a schema named after the role, ahead of public).
 */
async function findIndex(
  knex: Knex,
  table: string,
  name: string,
): Promise<{ schema: string; valid: boolean } | undefined> {
  const result = await knex.raw(
    `SELECT n.nspname AS schema, i.indisvalid AS valid
     FROM pg_index i
     JOIN pg_class c ON c.oid = i.indexrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE i.indrelid = to_regclass(?) AND c.relname = ?`,
    [table, name],
  );
  return result.rows[0];
}

async function dropIndex(
  knex: Knex,
  schema: string,
  name: string,
): Promise<void> {
  await knex.raw('DROP INDEX CONCURRENTLY IF EXISTS ??.??', [schema, name]);
}

/**
 * A CREATE INDEX CONCURRENTLY that fails part-way leaves an INVALID index behind, which
 * `IF NOT EXISTS` would then keep; drop it so a retried migration builds a working one.
 */
async function dropInvalidIndex(
  knex: Knex,
  table: string,
  name: string,
): Promise<void> {
  const index = await findIndex(knex, table, name);
  if (index && !index.valid) {
    await dropIndex(knex, index.schema, name);
  }
}

async function dropIndexOfTable(
  knex: Knex,
  table: string,
  name: string,
): Promise<void> {
  const index = await findIndex(knex, table, name);
  if (index) {
    await dropIndex(knex, index.schema, name);
  }
}

/**
 * Lookups by conversation (transcripts, message counts) and by session (call -> conversation) had no index.
 * Used by the guest logs endpoints (/api/guest-logs) and the dashboard's transcript view.
 */
export async function up(knex: Knex): Promise<void> {
  await dropInvalidIndex(
    knex,
    'conversation_messages',
    'idx_conversation_messages_conversation_id',
  );
  await knex.raw(`
    CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_conversation_messages_conversation_id
    ON conversation_messages (conversation_id, timestamp);
  `);
  await dropInvalidIndex(
    knex,
    'conversations',
    'idx_conversations_conversation_session_id',
  );
  await knex.raw(`
    CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_conversations_conversation_session_id
    ON conversations (conversation_session_id);
  `);
}

export async function down(knex: Knex): Promise<void> {
  await dropIndexOfTable(
    knex,
    'conversations',
    'idx_conversations_conversation_session_id',
  );
  await dropIndexOfTable(
    knex,
    'conversation_messages',
    'idx_conversation_messages_conversation_id',
  );
}
