import type { Client } from 'pg';

import { quoteIdent } from './quote-ident';
import type { JournalLocation } from './types/journal-location.type';

/**
 * Whether the migrations table has the columns for a migration that stopped halfway (drizzle-orm 1.0.0-rc.7 and
 * later add them on their first call). pg-migrate does not add them itself: drizzle-orm rc.6 does not read them
 * and would count a halfway row as applied.
 */
export async function journalTracksStatements(client: Client, journal: JournalLocation): Promise<boolean> {
  const { rows } = await client.query<{ columns: number }>(
    `SELECT count(*)::int AS columns FROM pg_attribute
      WHERE attrelid = to_regclass($1) AND attnum > 0 AND NOT attisdropped
        AND attname IN ('error_statement', 'error', 'applied_statements')`,
    [`${quoteIdent(journal.schema)}.${quoteIdent(journal.table)}`],
  );
  return rows[0]?.columns === 3;
}
