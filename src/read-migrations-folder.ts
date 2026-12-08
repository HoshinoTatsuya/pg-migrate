import { REFUSAL_REASON } from './constants/refusal-reason.constant';
import { readFolderMigrations } from './read-folder-migrations';
import { RefusalError } from './refusal.error';
import type { MigrationsFolder } from './types/migrations-folder.type';

/**
 * The folder migrations in drizzle's order, read by the installed drizzle-orm itself, so that hashes and
 * timestamps are exactly the ones drizzle records: a database migrated by drizzle's `migrate()` and one
 * migrated by pg-migrate agree in both directions.
 *
 * Refusals before any query: the layout of one line with drizzle-orm of the other; on 1.x a folder whose
 * name does not start with the 14-digit timestamp (drizzle would read its timestamp as NaN and fail on the
 * journal insert, in the middle of the deploy, after the earlier steps).
 */
export function readMigrationsFolder(migrationsFolder: string): MigrationsFolder {
  try {
    return readFolderMigrations(migrationsFolder);
  } catch (error) {
    // drizzle's own reader and the journal JSON fail with plain errors: a folder that cannot be read is a
    // refusal of the folder (same text), not a failure of the run.
    throw error instanceof RefusalError
      ? error
      : new RefusalError(REFUSAL_REASON.folder, error instanceof Error ? error.message : String(error), {
          cause: error,
        });
  }
}
