import type { Client } from 'pg';

import { quoteIdent } from './quote-ident';
import type { JournalLocation } from './types/journal-location.type';

/** The migrations drizzle-orm 0.45 recorded as applied. No journal yet: none. */
export async function journalRows(
  client: Client,
  journal: JournalLocation,
): Promise<{ hash: string; created_at: string }[]> {
  const qualified = `${quoteIdent(journal.schema)}.${quoteIdent(journal.table)}`;
  const exists = await client.query<{ journal: string | null }>('SELECT to_regclass($1) AS journal', [
    qualified,
  ]);
  if (exists.rows[0]?.journal === null || exists.rows[0]?.journal === undefined) {
    return [];
  }
  return (
    await client.query<{ hash: string; created_at: string }>(`SELECT hash, created_at FROM ${qualified}`)
  ).rows;
}
