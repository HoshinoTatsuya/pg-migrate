import type { Client } from 'pg';

import { DRIZZLE_LINE } from './constants/drizzle-line.constant';
import { quoteIdent } from './quote-ident';
import type { DrizzleLine } from './types/drizzle-line.type';
import type { DrizzleMigration } from './types/drizzle-migration.type';
import type { JournalLocation } from './types/journal-location.type';

/**
 * Records a migration applied outside drizzle's transaction with the row drizzle would record: `hash,
 * created_at` on 0.45, `hash, created_at, name` on 1.x (`applied_at` takes its DEFAULT now(), as in
 * drizzle's insert).
 */
export async function recordInJournal(
  client: Client,
  journal: JournalLocation,
  file: DrizzleMigration,
  line: DrizzleLine,
): Promise<void> {
  const table = `${quoteIdent(journal.schema)}.${quoteIdent(journal.table)}`;
  if (line === DRIZZLE_LINE.v1) {
    await client.query(`INSERT INTO ${table} ("hash", "created_at", "name") VALUES ($1, $2, $3)`, [
      file.hash,
      file.folderMillis,
      file.name,
    ]);
    return;
  }
  await client.query(`INSERT INTO ${table} ("hash", "created_at") VALUES ($1, $2)`, [
    file.hash,
    file.folderMillis,
  ]);
}
