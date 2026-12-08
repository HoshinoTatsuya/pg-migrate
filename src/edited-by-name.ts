import type { LocalMigration } from './types/local-migration.type';
import type { MigrationsFolder } from './types/migrations-folder.type';

/** drizzle-orm 1.x: applied by name with another hash. */
export function editedByName(
  folder: MigrationsFolder,
  applied: ReadonlyMap<string, string>,
): LocalMigration[] {
  return folder.migrations.filter((migration) => {
    const hash = applied.get(migration.tag);
    return hash !== undefined && hash !== migration.file.hash;
  });
}
