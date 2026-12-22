import type { Client } from 'pg';

import { appliedByName } from './applied-by-name';
import { DRIZZLE_LINE } from './constants/drizzle-line.constant';
import { lastApplied } from './last-applied';
import { migrationDirectives } from './migration-directives';
import { refuseHalfwayRows } from './refuse-halfway-rows';
import { resumePoint } from './resume-point';
import type { JournalLocation } from './types/journal-location.type';
import type { LocalMigration } from './types/local-migration.type';
import type { MigrationsFolder } from './types/migrations-folder.type';
import type { PartialMigration } from './types/partial-migration.type';
import type { PendingMigration } from './types/pending-migration.type';

/**
 * Migrations drizzle would apply now, by the rule of the folder's line: on 0.45 the timestamp is newer
 * than the last applied one, on 1.x the name is not in the table, or its row says it stopped
 * halfway (then `resume` is where to continue; a file it cannot be continued with is a refusal). Each comes with
 * its header, which says how to apply it.
 */
export async function pendingMigrations(
  client: Client,
  folder: MigrationsFolder,
  journal: JournalLocation,
): Promise<PendingMigration[]> {
  let isPending: (migration: LocalMigration) => boolean;
  let halfway: ReadonlyMap<string, PartialMigration> = new Map();
  let table = '';
  if (folder.line === DRIZZLE_LINE.v045) {
    await refuseHalfwayRows(client, journal);
    const last = await lastApplied(client, journal);
    isPending = (migration) => migration.file.folderMillis > last;
  } else {
    const { applied, partial, journal: rows } = await appliedByName(client, folder, journal);
    isPending = (migration) => !applied.has(migration.tag);
    halfway = partial;
    table = rows.qualified;
  }
  return folder.migrations.filter(isPending).map((migration) => {
    const directives = migrationDirectives(migration);
    const partial = halfway.get(migration.tag);
    return partial === undefined
      ? { ...migration, directives }
      : {
          ...migration,
          directives,
          resume: { id: partial.id, applied: resumePoint(migration, directives, partial, table) },
        };
  });
}
