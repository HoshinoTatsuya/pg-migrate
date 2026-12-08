import type { Client } from 'pg';

import { appliedByName } from './applied-by-name';
import { REFUSAL_REASON } from './constants/refusal-reason.constant';
import { outOfOrderMigrations } from './out-of-order-migrations';
import { RefusalError } from './refusal.error';
import type { AppliedByName } from './types/applied-by-name.type';
import type { JournalLocation } from './types/journal-location.type';
import type { MigrationsFolder } from './types/migrations-folder.type';

/**
 * The drizzle-orm 1.x counterpart of the 0.45 "skipped migration" refusal, BEFORE any change.
 *
 * drizzle 1.x applies every migration whose name is not in the table. A migration from a branch merged
 * after a newer one is therefore no longer skipped but applied out of order, after migrations written
 * later than it, and drizzle says nothing. That is a refusal by default, naming the migrations; with
 * `allowOutOfOrder` a log line, and they are applied in folder order.
 *
 * Also refused: a row without a name (written by drizzle-orm 0.45 after the table was upgraded, e.g. by a
 * rolled-back version of the service) whose hash is a folder migration not applied by name: drizzle 1.x
 * ignores such rows and would apply that migration a second time. An applied migration whose file changed
 * since (same name, different hash) is a log line: drizzle does not repeat it.
 */
export async function refuseOutOfOrder(
  client: Client,
  log: (line: string) => void,
  folder: MigrationsFolder,
  journal: JournalLocation,
  allowOutOfOrder: boolean,
): Promise<AppliedByName> {
  const state = await appliedByName(client, folder, journal);
  const table = state.journal.qualified;
  const notApplied = new Map(
    folder.migrations
      .filter((migration) => !state.applied.has(migration.tag))
      .map((migration) => [migration.file.hash, migration.tag]),
  );
  const again = state.journal.rows.flatMap((row) => {
    const tag = row.name === null && state.journal.state === 'named' ? notApplied.get(row.hash) : undefined;
    return tag === undefined ? [] : [{ id: row.id, tag }];
  });
  if (again.length > 0) {
    throw new RefusalError(
      REFUSAL_REASON.journalRows,
      `the migrations table ${table} has rows without a name whose hash is a migration not applied by name: ` +
        `${again.map((row) => `id ${row.id} = ${row.tag}`).join(', ')}. drizzle-orm 1.x ignores rows without a name and ` +
        'would apply these migrations again; such rows are written by drizzle-orm 0.45 after the table was upgraded ' +
        `(an older version of the application). If the migration is applied, record its name: ` +
        `${again.map((row) => `UPDATE ${table} SET name = '${row.tag}' WHERE id = ${row.id}`).join('; ')}`,
    );
  }
  const edited = folder.migrations.filter((migration) => {
    const hash = state.applied.get(migration.tag);
    return hash !== undefined && hash !== migration.file.hash;
  });
  if (edited.length > 0) {
    log(
      `applied migrations were edited after being applied: ${edited.map((migration) => migration.tag).join(', ')} — ` +
        'drizzle will not repeat them, the database matches the previous text',
    );
  }
  const { late, last } = outOfOrderMigrations(folder, state.applied);
  if (late.length > 0 && last !== undefined) {
    const names = late.map((migration) => migration.tag).join(', ');
    if (!allowOutOfOrder) {
      throw new RefusalError(
        REFUSAL_REASON.outOfOrder,
        `migrations ${names} are older than the last applied one (${last.tag}), and the table ${table} does not have ` +
          'them: drizzle-orm 1.x would apply them now, out of order, without a warning. Usually this is a migration from ' +
          'a branch merged after a newer one. If it does not depend on the newer migrations and they do not depend on it, ' +
          `run with allowOutOfOrder: true; otherwise give it a timestamp after ${last.tag} (rename its folder)`,
      );
    }
    log(`applying out of order (allowOutOfOrder): ${names} — older than the last applied ${last.tag}`);
  }
  return state;
}
