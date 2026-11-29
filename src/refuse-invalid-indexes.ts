import type { Client } from 'pg';

import { LEFTOVER_INDEX_NAME } from './constants/leftover-index-name.constant';
import { MIGRATE_DEFAULTS } from './constants/migrate-defaults.constant';
import { quoteIdent } from './quote-ident';

/**
 * Refuses the deploy on an INVALID index of the schema, BEFORE any change.
 *
 * An INVALID index is the trace of a failed `CREATE INDEX CONCURRENTLY` or `REINDEX
 * CONCURRENTLY`. Postgres does not choose it as the `ON CONFLICT` arbiter: an insert with
 * a conflict target on it answers 42P10 on EVERY call, while the application
 * starts as if nothing happened (that is what happened in production while there was no
 * check).
 *
 * A rebuild leftover (`_ccnew`, `_ccold`) is garbage next to an intact index: it gets
 * a line with DROP, no refusal. An INVALID index without such a suffix is a real one;
 * it is rebuilt, not dropped (DROP would silently remove the constraint).
 */
export async function refuseInvalidIndexes(
  client: Client,
  log: (line: string) => void,
  schema: string = MIGRATE_DEFAULTS.SCHEMA,
): Promise<void> {
  const result = await client.query<{ index: string; table: string }>(
    `SELECT c.relname AS index, t.relname AS table
       FROM pg_index i
       JOIN pg_class c ON c.oid = i.indexrelid
       JOIN pg_class t ON t.oid = i.indrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND NOT i.indisvalid
      ORDER BY c.relname`,
    [schema],
  );
  for (const leftover of result.rows.filter((row) => LEFTOVER_INDEX_NAME.test(row.index))) {
    log(
      `index ${leftover.index} (${leftover.table}) is INVALID — a leftover of a failed *_CONCURRENTLY rebuild, ` +
        `never an arbiter; remove it: DROP INDEX CONCURRENTLY ${quoteIdent(schema)}.${quoteIdent(leftover.index)}`,
    );
  }
  const broken = result.rows.filter((row) => !LEFTOVER_INDEX_NAME.test(row.index));
  if (broken.length > 0) {
    throw new Error(
      `INVALID indexes in schema ${schema}: ${broken.map((row) => `${row.index} (table ${row.table})`).join(', ')}. ` +
        'Postgres does not choose an INVALID index as the ON CONFLICT arbiter: an insert with a conflict target on it answers ' +
        '42P10 on every call. Rebuild before the deploy, each with a separate statement outside a transaction: ' +
        // With the schema and quoting: the command is copied into psql as is, and
        // search_path there may not contain the service schema.
        broken
          .map((row) => `REINDEX INDEX CONCURRENTLY ${quoteIdent(schema)}.${quoteIdent(row.index)}`)
          .join('; ') +
        '. A unique index will not rebuild while the table has duplicates of its key: ' +
        // The planner looks for duplicates through the live index and does not see them: search without indexes.
        'find them first with SET enable_indexscan = off.',
    );
  }
}
