import type { Client } from 'pg';
import { REFUSAL_REASON } from './constants/refusal-reason.constant';
import { matchLegacyRows } from './match-legacy-rows';
import { parseAppliedStatements } from './parse-applied-statements';
import { readJournalRows } from './read-journal-rows';
import { RefusalError } from './refusal.error';
import type { AppliedByName } from './types/applied-by-name.type';
import type { JournalLocation } from './types/journal-location.type';
import type { MigrationsFolder } from './types/migrations-folder.type';
import type { PartialMigration } from './types/partial-migration.type';

/**
 * Applied migrations as drizzle-orm 1.x sees them: the names in the table, except a row whose migration stopped
 * halfway (`applied_statements` is not NULL; drizzle-orm rc.7 and later): that one is `partial`, unless another
 * row records it as applied. A table still in the 0.45 shape
 * is read as drizzle's in-place upgrade would name it, without writing anything (the plan and the drift
 * check only read); a row of it that matches no folder migration is a refusal, as it is for drizzle's
 * upgrade.
 */
export async function appliedByName(
  client: Client,
  folder: MigrationsFolder,
  journal: JournalLocation,
): Promise<AppliedByName> {
  const rows = await readJournalRows(client, journal);
  if (rows.state === 'named') {
    const applied = new Map<string, string>();
    const partial = new Map<string, PartialMigration>();
    for (const row of rows.rows) {
      const statements = parseAppliedStatements(row, rows.qualified);
      if (row.name === null) {
        continue;
      }
      if (statements === null) {
        applied.set(row.name, row.hash);
      } else if (!partial.has(row.name)) {
        partial.set(row.name, { id: row.id, applied: statements });
      }
    }
    for (const name of applied.keys()) {
      partial.delete(name);
    }
    return { journal: rows, applied, partial, upgrade: [] };
  }
  if (rows.state === 'missing') {
    return { journal: rows, applied: new Map(), partial: new Map(), upgrade: [] };
  }
  const { matched, unmatched } = matchLegacyRows(rows.rows, folder.migrations);
  if (unmatched.length > 0) {
    throw new RefusalError(
      REFUSAL_REASON.journalRows,
      `the migrations table ${rows.qualified} is in the drizzle-orm 0.45 shape (no name column), and ${unmatched.length} ` +
        `of its rows (ids: ${unmatched.join(', ')}) match no migration of ${folder.path} by timestamp or hash: drizzle-orm 1.x ` +
        'refuses to upgrade such a table as well. Usually the table is shared with another service (give each its own ' +
        'migrationsSchema/migrationsTable) or migrations were removed from the folder; nothing was changed',
    );
  }
  return {
    journal: rows,
    applied: new Map(matched.map((row) => [row.name, row.hash] as const)),
    partial: new Map(),
    upgrade: matched.map(({ id, name }) => ({ id, name })),
  };
}
