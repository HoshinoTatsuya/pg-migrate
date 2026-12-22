import type { LocalMigration } from './types/local-migration.type';
import type { MigrationsFolder } from './types/migrations-folder.type';

/**
 * Folder migrations that drizzle-orm 1.x would apply out of order: not applied, yet older (earlier in
 * the folder order) than the last applied one. drizzle 1.x applies by name, so it applies them now,
 * without a word; drizzle 0.45 would have skipped them on every deploy. A migration that stopped halfway (`partial`)
 * counts as the last one too: the database already has part of it.
 */
export function outOfOrderMigrations(
  folder: MigrationsFolder,
  applied: ReadonlyMap<string, string>,
  partial: ReadonlyMap<string, unknown>,
): { readonly late: readonly LocalMigration[]; readonly last: LocalMigration | undefined } {
  const last = folder.migrations.findLast(
    (migration) => applied.has(migration.tag) || partial.has(migration.tag),
  );
  if (last === undefined) {
    return { late: [], last };
  }
  return {
    late: folder.migrations.filter(
      (migration) => migration.index < last.index && !applied.has(migration.tag),
    ),
    last,
  };
}
