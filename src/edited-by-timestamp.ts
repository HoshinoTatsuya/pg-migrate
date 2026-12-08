import type { LocalMigration } from './types/local-migration.type';
import type { MigrationsFolder } from './types/migrations-folder.type';

/** drizzle-orm 0.45: the timestamp is applied, the hash is not, and no other applied file explains it. */
export function editedByTimestamp(
  folder: MigrationsFolder,
  rows: ReadonlyArray<{ readonly hash: string; readonly created_at: string }>,
): LocalMigration[] {
  if (rows.length === 0) {
    return [];
  }
  const last = Math.max(...rows.map((row) => Number(row.created_at)));
  const hashes = new Set(rows.map((row) => row.hash));
  const millis = new Set(rows.map((row) => Number(row.created_at)));
  const appliedHere = new Set(
    folder.migrations
      .filter((migration) => hashes.has(migration.file.hash))
      .map((migration) => migration.file.folderMillis),
  );
  return folder.migrations.filter(
    (migration) =>
      migration.file.folderMillis <= last &&
      !hashes.has(migration.file.hash) &&
      millis.has(migration.file.folderMillis) &&
      !appliedHere.has(migration.file.folderMillis),
  );
}
