import type { Client } from 'pg';

import { appliedByName } from './applied-by-name';
import { REFUSAL_REASON } from './constants/refusal-reason.constant';
import { editedByName } from './edited-by-name';
import { migrationDirectives } from './migration-directives';
import { outOfOrderMigrations } from './out-of-order-migrations';
import { RefusalError } from './refusal.error';
import { resumePoint } from './resume-point';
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
 *
 * A migration that stopped halfway (`-- drizzle:no-transaction`, drizzle-orm rc.7 and later) is continued: a log
 * line says from where, and a file it cannot be continued with is a refusal here, before any change
 * (`resumePoint`). One that is not in the folder is a log line: nothing can finish it from here.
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
  const edited = editedByName(folder, state.applied);
  if (edited.length > 0) {
    log(
      `applied migrations were edited after being applied: ${edited.map((migration) => migration.tag).join(', ')} — ` +
        'drizzle will not repeat them, the database matches the previous text (plan lists them as edited)',
    );
  }
  for (const [name, partial] of state.partial) {
    const migration = folder.migrations.find((item) => item.tag === name);
    if (migration === undefined) {
      log(
        `migration ${name} is partially applied (${table} id ${partial.id}) and is not in the folder: not continued`,
      );
      continue;
    }
    const applied = resumePoint(migration, migrationDirectives(migration), partial, table);
    log(
      `migration ${name} is partially applied: to be continued after statement ${applied} of ${migration.file.sql.length}`,
    );
  }
  const { late, last } = outOfOrderMigrations(folder, state.applied, state.partial);
  if (late.length > 0 && last !== undefined) {
    const names = late.map((migration) => migration.tag).join(', ');
    const halfway = late.map((migration) => migration.tag).filter((tag) => state.partial.has(tag));
    if (!allowOutOfOrder) {
      throw new RefusalError(
        REFUSAL_REASON.outOfOrder,
        `migrations ${names} are older than the last applied one (${last.tag}), and the table ${table} does not record ` +
          'them as applied: drizzle-orm 1.x would apply them now, out of order, without a warning. Usually this is a migration from ' +
          'a branch merged after a newer one. If it does not depend on the newer migrations and they do not depend on it, ' +
          `run with allowOutOfOrder: true; otherwise give it a timestamp after ${last.tag} (rename its folder; a database that ` +
          'already has it, such as a developer machine or staging, will run it again under the new name)' +
          (halfway.length === 0
            ? ''
            : `. Do not rename ${halfway.join(', ')}: it is partially applied, its row is found by the folder name, and under ` +
              'a new name it would start over; allowOutOfOrder: true continues it'),
      );
    }
    log(`applying out of order (allowOutOfOrder): ${names} — older than the last applied ${last.tag}`);
  }
  return state;
}
