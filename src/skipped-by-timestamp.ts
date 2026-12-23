import { editedByTimestamp } from './edited-by-timestamp';
import type { LocalMigration } from './types/local-migration.type';
import type { MigrationsFolder } from './types/migrations-folder.type';

/**
 * drizzle-orm 0.45: the migrations drizzle would never apply. Not newer than the last journal entry, while the journal
 * has neither their hash nor, as an edited migration, their timestamp (`editedByTimestamp`).
 */
export function skippedByTimestamp(
  folder: MigrationsFolder,
  rows: ReadonlyArray<{ readonly hash: string; readonly created_at: string }>,
): LocalMigration[] {
  const last = Math.max(...rows.map((row) => Number(row.created_at)));
  const hashes = new Set(rows.map((row) => row.hash));
  const edited = new Set(editedByTimestamp(folder, rows).map((migration) => migration.tag));
  return folder.migrations.filter(
    ({ file, tag }) => file.folderMillis <= last && !hashes.has(file.hash) && !edited.has(tag),
  );
}
