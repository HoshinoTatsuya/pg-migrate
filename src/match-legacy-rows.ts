import type { JournalRow } from './types/journal-row.type';
import type { LocalMigration } from './types/local-migration.type';

/**
 * The names drizzle-orm 1.x gives the rows of a 0.45 migrations table when it upgrades it
 * (`upToV1` of `up-migrations/pg-program`), with its rules exactly, so that pg-migrate and drizzle
 * name the same rows the same way: a row's `created_at` truncated to whole seconds is looked up among the
 * folder timestamps; one candidate is taken as is, several are told apart by hash, none falls back to
 * the hash alone. A row that matches nothing is `unmatched` (drizzle refuses the upgrade then).
 */
export function matchLegacyRows(
  rows: readonly JournalRow[],
  migrations: readonly LocalMigration[],
): { matched: Array<{ id: number; name: string; hash: string }>; unmatched: number[] } {
  const sorted = [...migrations].sort((a, b) =>
    a.file.folderMillis !== b.file.folderMillis
      ? a.file.folderMillis - b.file.folderMillis
      : a.tag.localeCompare(b.tag),
  );
  const byMillis = new Map<number, LocalMigration[]>();
  const byHash = new Map<string, LocalMigration>();
  for (const migration of sorted) {
    byMillis.set(migration.file.folderMillis, [
      ...(byMillis.get(migration.file.folderMillis) ?? []),
      migration,
    ]);
    byHash.set(migration.file.hash, migration);
  }
  const matched: Array<{ id: number; name: string; hash: string }> = [];
  const unmatched: number[] = [];
  for (const row of rows) {
    const text = String(row.createdAt);
    const millis = Number(`${text.substring(0, text.length - 3)}000`);
    const candidates = byMillis.get(millis);
    const found =
      candidates !== undefined && candidates.length === 1
        ? candidates[0]
        : candidates !== undefined && candidates.length > 1
          ? candidates.find((candidate) => candidate.file.hash === row.hash)
          : byHash.get(row.hash);
    if (found === undefined) {
      unmatched.push(row.id);
    } else {
      matched.push({ id: row.id, name: found.tag, hash: row.hash });
    }
  }
  return { matched, unmatched };
}
