import { readMigrationFiles } from 'drizzle-orm/migrator';
import type { Client } from 'pg';

import { quoteIdent } from './quote-ident';
import type { JournalFile } from './types/journal-file.type';
import type { JournalLocation } from './types/journal-location.type';

/**
 * The number of the snapshot to compare the database with: the last migration of the folder APPLIED
 * in the database (by hash in the journal), not the last entry of `_journal.json`. After phase
 * `expand` the contract migrations are not applied yet, and the snapshot of the last entry would describe
 * a schema the database does not have. No journal in the database: the last entry (the check
 * will loudly show that nothing is applied); a journal exists but has not a single migration
 * of the folder: a refusal, there is nothing to compare with, and an empty answer would mean
 * "no drift".
 */
export async function snapshotEntry(
  client: Client,
  migrationsFolder: string,
  journalFile: JournalFile,
  journal: JournalLocation,
): Promise<number | undefined> {
  if (journalFile.entries.length === 0) {
    return undefined;
  }
  const last = journalFile.entries.length - 1;
  const qualified = `${quoteIdent(journal.schema)}.${quoteIdent(journal.table)}`;
  const exists = await client.query<{ journal: string | null }>('SELECT to_regclass($1) AS journal', [
    qualified,
  ]);
  if (exists.rows[0]?.journal === null || exists.rows[0]?.journal === undefined) {
    return last;
  }
  const applied = new Set(
    (await client.query<{ hash: string }>(`SELECT hash FROM ${qualified}`)).rows.map((row) => row.hash),
  );
  const files = readMigrationFiles({ migrationsFolder });
  for (let position = files.length - 1; position >= 0; position -= 1) {
    if (applied.has(files[position]?.hash as string)) {
      return position;
    }
  }
  throw new Error(
    `detectSchemaDrift: the journal ${qualified} has none of the folder migrations (${migrationsFolder}); there is nothing ` +
      'to compare the database with (the migrations of this folder were never applied, or it is a different journal: migrationsSchema/migrationsTable)',
  );
}
