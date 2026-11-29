import type { Client } from 'pg';

import type { DrizzleLine } from './drizzle-line.type';
import type { DrizzleMigration } from './drizzle-migration.type';
import type { JournalLocation } from './journal-location.type';

/** The part of the installed drizzle-orm the migrator uses, the same on both lines. */
export interface DrizzleAdapter {
  readonly line: DrizzleLine;
  /**
   * drizzle's own `readMigrationFiles`: statements, hash and timestamp exactly as drizzle computes them
   * (sha256 of the file text; `when` of the journal on 0.45, the folder timestamp on 1.x). `name` is
   * the folder name on 1.x and `undefined` on 0.45.
   */
  readonly readMigrationFiles: (
    migrationsFolder: string,
  ) => ReadonlyArray<Omit<DrizzleMigration, 'name'> & { readonly name: string | undefined }>;
  /**
   * drizzle's own migration transaction over exactly these migrations: it creates the journal schema and
   * table if missing, applies those of the list it considers pending (0.45: newer than the last
   * `created_at`; 1.x: name not in the table) and records them. An empty list only creates the journal.
   */
  readonly migrate: (
    client: Client,
    migrations: readonly DrizzleMigration[],
    journal: JournalLocation,
  ) => Promise<void>;
}
