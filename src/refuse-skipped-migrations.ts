import type { Client } from 'pg';

import { readMigrationsFolder } from './read-migrations-folder';
import { refuseUnappliedMigrations } from './refuse-unapplied-migrations';

/**
 * Refuses the deploy, BEFORE any change, on a migration of the folder that drizzle would not apply in
 * order. drizzle-orm 0.45 (a drizzle-kit 0.x folder): a migration with a timestamp older than the last
 * applied one is skipped silently on every 0.45 deploy. drizzle-orm 1.x (a drizzle-kit 1.x folder): such a migration
 * is applied out of order, without a warning; `allowOutOfOrder` lets it through with a log line.
 * `runMigrations` calls the same check before and after `beforeMigrate`.
 */
export async function refuseSkippedMigrations(
  client: Client,
  log: (line: string) => void,
  migrationsFolder: string,
  journal: { schema: string; table: string },
  options: { readonly allowOutOfOrder?: boolean } = {},
): Promise<void> {
  await refuseUnappliedMigrations(
    client,
    log,
    readMigrationsFolder(migrationsFolder),
    journal,
    options.allowOutOfOrder === true,
  );
}
