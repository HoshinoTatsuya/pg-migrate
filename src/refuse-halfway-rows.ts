import type { Client } from 'pg';

import { REFUSAL_REASON } from './constants/refusal-reason.constant';
import { parseAppliedStatements } from './parse-applied-statements';
import { readJournalRows } from './read-journal-rows';
import { RefusalError } from './refusal.error';
import type { JournalLocation } from './types/journal-location.type';

/**
 * drizzle-orm 0.45 on a table drizzle-orm 1.x (rc.7 and later) has written to, after a rollback of the application:
 * a row whose migration stopped halfway is a refusal, before any change. 0.45 compares timestamps only, so it takes
 * the row as applied and never runs the statements that are left.
 */
export async function refuseHalfwayRows(client: Client, journal: JournalLocation): Promise<void> {
  const { rows, qualified } = await readJournalRows(client, journal);
  const states = rows.map((row) => ({ row, full: parseAppliedStatements(row, qualified) === null }));
  // A full row of the same name: the migration is applied, as 1.x reads it too (`appliedByName`).
  const applied = new Set(states.filter(({ full }) => full).map(({ row }) => row.name));
  const halfway = states.filter(({ row, full }) => !full && !applied.has(row.name)).map(({ row }) => row);
  if (halfway.length > 0) {
    throw new RefusalError(
      REFUSAL_REASON.partiallyApplied,
      `the migrations table ${qualified} has migrations that stopped halfway: ` +
        `${halfway.map((row) => `${row.name ?? 'no name'} (id ${row.id})`).join(', ')}. drizzle-orm 0.45 reads such a row as ` +
        'applied and would never run the statements that are left: finish the migration with drizzle-orm 1.0.0-rc.7 or ' +
        'later (pg-migrate or drizzle itself), then go back to 0.45. If it belongs to another application sharing the ' +
        'table, give each its own migrationsSchema/migrationsTable. Nothing was changed',
    );
  }
}
