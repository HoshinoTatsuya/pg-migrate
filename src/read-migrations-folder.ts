import { DRIZZLE_LINE } from './constants/drizzle-line.constant';
import { drizzleAdapter } from './drizzle-adapter';
import { folderLine } from './folder-line';
import { readJournalFile } from './read-journal-file';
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
  const line = folderLine(migrationsFolder);
  const drizzle = drizzleAdapter();
  if (line === DRIZZLE_LINE.v045 && drizzle.line === DRIZZLE_LINE.v1) {
    throw new Error(
      `migrations folder ${migrationsFolder} is in the drizzle-kit 0.x layout (meta/_journal.json), but the installed ` +
        'drizzle-orm is 1.x, which refuses it. Convert the folder with drizzle-kit up (drizzle-kit 1.x) and deploy the ' +
        'result; the first run upgrades the migrations table in place',
    );
  }
  if (line === DRIZZLE_LINE.v1 && drizzle.line === DRIZZLE_LINE.v045) {
    throw new Error(
      `migrations folder ${migrationsFolder} is in the drizzle-kit 1.x layout (<timestamp>_<name>/migration.sql), but ` +
        'the installed drizzle-orm is 0.45, which reads only meta/_journal.json: install drizzle-orm 1.x together with drizzle-kit 1.x',
    );
  }
  const files = drizzle.readMigrationFiles(migrationsFolder);
  if (line === DRIZZLE_LINE.v045) {
    const journal = readJournalFile(migrationsFolder);
    return {
      path: migrationsFolder,
      line,
      migrations: files.map((file, index) => {
        const tag = journal.entries[index]?.tag ?? `#${index}`;
        return { index, tag, file: { ...file, name: tag } };
      }),
    };
  }
  return {
    path: migrationsFolder,
    line,
    migrations: files.map((file, index) => {
      const name = file.name ?? '';
      if (!/^\d{14}/.test(name) || !Number.isFinite(file.folderMillis)) {
        throw new Error(
          `migration folder ${name} in ${migrationsFolder}: the name must start with the 14-digit UTC timestamp ` +
            '(YYYYMMDDhhmmss_name, as drizzle-kit 1.x writes it); drizzle reads the timestamp from it',
        );
      }
      return { index, tag: name, file: { ...file, name } };
    }),
  };
}
