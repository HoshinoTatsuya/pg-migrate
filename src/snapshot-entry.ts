import type { Client } from 'pg';
import { REFUSAL_REASON } from './constants/refusal-reason.constant';
import { quoteIdent } from './quote-ident';
import { RefusalError } from './refusal.error';
import type { JournalLocation } from './types/journal-location.type';
import type { LocalMigration } from './types/local-migration.type';
import type { MigrationsFolder } from './types/migrations-folder.type';

/**
 * The migration whose snapshot to compare the database with: the last migration of the folder APPLIED
 * in the database (by hash in the journal), not the last entry of `_journal.json`. After phase
 * `expand` the contract migrations are not applied yet, and the snapshot of the last entry would describe
 * a schema the database does not have. No journal in the database: the last entry (the check
 * will loudly show that nothing is applied); a journal exists but has not a single migration
 * of the folder: a refusal, there is nothing to compare with, and an empty answer would mean
 * "no drift".
 */
export async function snapshotEntry(
  client: Client,
  folder: MigrationsFolder,
  journal: JournalLocation,
): Promise<LocalMigration | undefined> {
  const last = folder.migrations.at(-1);
  if (last === undefined) {
    return undefined;
  }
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
  const found = folder.migrations.findLast((migration) => applied.has(migration.file.hash));
  if (found !== undefined) {
    return found;
  }
  throw new RefusalError(
    REFUSAL_REASON.nothingApplied,
    `detectSchemaDrift: the journal ${qualified} has none of the folder migrations (${folder.path}); there is nothing ` +
      'to compare the database with (the migrations of this folder were never applied, or it is a different journal: migrationsSchema/migrationsTable)',
  );
}
