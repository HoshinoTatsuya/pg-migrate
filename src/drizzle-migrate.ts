import type { Client } from 'pg';

import { drizzleAdapter } from './drizzle-adapter';
import type { DrizzleMigration } from './types/drizzle-migration.type';
import type { JournalLocation } from './types/journal-location.type';

/**
 * A drizzle transaction over the given migrations, with the same function drizzle's own `migrate`
 * calls (it only reads the folder and passes ALL migrations): the journal, the hashes and the rule of
 * which ones are pending are drizzle's (0.45: newer than the last entry; 1.x: name not in the table).
 * The migration list is passed directly, without a temporary copy of the folder: the temporary folder
 * required a writable tmpdir, and a pod's `readOnlyRootFilesystem` broke exactly the deploy with a
 * migration outside a transaction. An empty list creates the journal schema and table.
 */
export async function drizzleMigrate(
  client: Client,
  migrations: readonly DrizzleMigration[],
  journal: JournalLocation,
): Promise<void> {
  await drizzleAdapter().migrate(client, migrations, journal);
}
