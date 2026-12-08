import type { Client } from 'pg';

import { appliedByName } from './applied-by-name';
import { DRIZZLE_LINE } from './constants/drizzle-line.constant';
import { editedByName } from './edited-by-name';
import { editedByTimestamp } from './edited-by-timestamp';
import { quoteIdent } from './quote-ident';
import type { JournalLocation } from './types/journal-location.type';
import type { LocalMigration } from './types/local-migration.type';
import type { MigrationsFolder } from './types/migrations-folder.type';

/**
 * Folder migrations the journal counts as applied whose text is not the one applied (a file edited after its
 * deploy, or a folder of another application whose timestamps the journal has): drizzle will not repeat them,
 * so the database matches the PREVIOUS text, and nothing is pending for them.
 *
 *  - drizzle-orm 1.x: the name is in the table with another hash (`editedByName`);
 *  - 0.45: the timestamp is in the table, the hash is not, and no other folder file with that timestamp is
 *    applied (then it is a second migration with the same timestamp: skipped, not edited) (`editedByTimestamp`).
 *
 * The same two rules decide the log line of `runMigrations` and the `edited` list of `planMigrations`.
 */
export async function editedMigrations(
  client: Client,
  folder: MigrationsFolder,
  journal: JournalLocation,
): Promise<LocalMigration[]> {
  if (folder.line === DRIZZLE_LINE.v1) {
    return editedByName(folder, (await appliedByName(client, folder, journal)).applied);
  }
  const qualified = `${quoteIdent(journal.schema)}.${quoteIdent(journal.table)}`;
  const exists = await client.query<{ journal: string | null }>('SELECT to_regclass($1) AS journal', [
    qualified,
  ]);
  if (exists.rows[0]?.journal === null || exists.rows[0]?.journal === undefined) {
    return [];
  }
  const rows = (
    await client.query<{ hash: string; created_at: string }>(`SELECT hash, created_at FROM ${qualified}`)
  ).rows;
  return editedByTimestamp(folder, rows);
}
