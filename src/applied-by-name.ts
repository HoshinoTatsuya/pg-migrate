import type { Client } from 'pg';
import { REFUSAL_REASON } from './constants/refusal-reason.constant';
import { matchLegacyRows } from './match-legacy-rows';
import { readJournalRows } from './read-journal-rows';
import { RefusalError } from './refusal.error';
import type { AppliedByName } from './types/applied-by-name.type';
import type { JournalLocation } from './types/journal-location.type';
import type { MigrationsFolder } from './types/migrations-folder.type';

/**
 * Applied migrations as drizzle-orm 1.x sees them: the names in the table. A table still in the 0.45 shape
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
    return {
      journal: rows,
      applied: new Map(
        rows.rows.flatMap((row) => (row.name === null ? [] : [[row.name, row.hash] as const])),
      ),
      upgrade: [],
    };
  }
  if (rows.state === 'missing') {
    return { journal: rows, applied: new Map(), upgrade: [] };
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
    upgrade: matched.map(({ id, name }) => ({ id, name })),
  };
}
