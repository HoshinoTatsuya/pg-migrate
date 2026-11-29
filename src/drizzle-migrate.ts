import type { MigrationMeta } from 'drizzle-orm/migrator';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';

import type { JournalLocation } from './types/journal-location.type';

/**
 * A drizzle transaction over the given migrations, with the same `dialect.migrate` that
 * drizzle's `migrate` calls (it only reads the folder and passes ALL migrations):
 * the journal, the hashes and the "newer than the last entry" rule are drizzle's. The migration list
 * is passed directly, without a temporary copy of the folder: the temporary folder required
 * a writable tmpdir, and a pod's `readOnlyRootFilesystem` broke exactly the deploy with
 * a migration outside a transaction. An empty list creates the journal schema and table.
 */
export async function drizzleMigrate(
  client: Client,
  migrations: readonly MigrationMeta[],
  journal: JournalLocation,
): Promise<void> {
  const db = drizzle(client) as unknown as {
    dialect: { migrate(migrations: MigrationMeta[], session: unknown, config: object): Promise<void> };
    session: unknown;
  };
  await db.dialect.migrate([...migrations], db.session, {
    migrationsSchema: journal.schema,
    migrationsTable: journal.table,
  });
}
