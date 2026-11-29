import type { Client } from 'pg';

import { quoteIdent } from './quote-ident';
import type { JournalLocation } from './types/journal-location.type';
import type { JournalRows } from './types/journal-rows.type';

/**
 * The migrations table rows, read only. Its shape is decided the way drizzle-orm 1.x decides it
 * (`up-migrations/pg-program`): a table with a `name` column is the 1.x shape, without it the 0.45 shape
 * (`id, hash, created_at`) that 1.x upgrades in place.
 */
export async function readJournalRows(client: Client, journal: JournalLocation): Promise<JournalRows> {
  const qualified = `${quoteIdent(journal.schema)}.${quoteIdent(journal.table)}`;
  const { rows: found } = await client.query<{ journal: string | null; named: boolean }>(
    `SELECT to_regclass($1)::text AS journal,
            EXISTS (SELECT 1 FROM pg_attribute
                     WHERE attrelid = to_regclass($1) AND attname = 'name' AND attnum > 0 AND NOT attisdropped) AS named`,
    [qualified],
  );
  if (found[0]?.journal === null || found[0]?.journal === undefined) {
    return { qualified, state: 'missing', rows: [] };
  }
  const named = found[0].named;
  const { rows } = await client.query<{
    id: number;
    hash: string;
    created_at: string | null;
    name: string | null;
  }>(
    `SELECT id, hash, created_at::text AS created_at, ${named ? 'name' : 'NULL::text AS name'} FROM ${qualified} ORDER BY id`,
  );
  return {
    qualified,
    state: named ? 'named' : 'legacy',
    rows: rows.map((row) => ({ id: row.id, hash: row.hash, createdAt: row.created_at, name: row.name })),
  };
}
