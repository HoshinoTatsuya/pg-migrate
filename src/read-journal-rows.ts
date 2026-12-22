import type { Client } from 'pg';

import { quoteIdent } from './quote-ident';
import type { JournalLocation } from './types/journal-location.type';
import type { JournalRows } from './types/journal-rows.type';

/**
 * The migrations table rows, read only. Its shape is decided the way drizzle-orm 1.x decides it
 * (`up-migrations/pg-program`): a table with a `name` column is the 1.x shape, without it the 0.45 shape
 * (`id, hash, created_at`) that 1.x upgrades in place. `applied_statements` is read when the table has it
 * (drizzle-orm 1.0.0-rc.7 and later): not NULL while a migration is only partially applied.
 */
export async function readJournalRows(client: Client, journal: JournalLocation): Promise<JournalRows> {
  const qualified = `${quoteIdent(journal.schema)}.${quoteIdent(journal.table)}`;
  const { rows: found } = await client.query<{ journal: string | null; named: boolean; tracked: boolean }>(
    `SELECT to_regclass($1)::text AS journal,
            EXISTS (SELECT 1 FROM pg_attribute
                     WHERE attrelid = to_regclass($1) AND attname = 'name' AND attnum > 0 AND NOT attisdropped) AS named,
            EXISTS (SELECT 1 FROM pg_attribute
                     WHERE attrelid = to_regclass($1) AND attname = 'applied_statements' AND attnum > 0
                       AND NOT attisdropped) AS tracked`,
    [qualified],
  );
  if (found[0]?.journal === null || found[0]?.journal === undefined) {
    return { qualified, state: 'missing', rows: [] };
  }
  const { named, tracked } = found[0];
  const { rows } = await client.query<{
    id: number;
    hash: string;
    created_at: string | null;
    name: string | null;
    applied_statements: string | null;
  }>(
    `SELECT id, hash, created_at::text AS created_at, ${named ? 'name' : 'NULL::text AS name'},
            ${tracked ? 'applied_statements::text' : 'NULL::text'} AS applied_statements FROM ${qualified} ORDER BY id`,
  );
  return {
    qualified,
    state: named ? 'named' : 'legacy',
    rows: rows.map((row) => ({
      id: row.id,
      hash: row.hash,
      createdAt: row.created_at,
      name: row.name,
      appliedStatements: row.applied_statements,
    })),
  };
}
