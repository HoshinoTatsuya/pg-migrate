import type { Client } from 'pg';

import { appliedByName } from './applied-by-name';
import { DRIZZLE_LINE } from './constants/drizzle-line.constant';
import { lastApplied } from './last-applied';
import { readDirectives } from './read-directives';
import type { JournalLocation } from './types/journal-location.type';
import type { LocalMigration } from './types/local-migration.type';
import type { MigrationsFolder } from './types/migrations-folder.type';
import type { PendingMigration } from './types/pending-migration.type';

/**
 * Migrations drizzle would apply now, by the rule of the folder's line: on 0.45 the timestamp is newer
 * than the last applied one, on 1.x the name is not in the table. Each comes with its header, which says
 * how to apply it (the text is drizzle's statements joined back with the breakpoint it split them on,
 * that is, the file as it is).
 */
export async function pendingMigrations(
  client: Client,
  folder: MigrationsFolder,
  journal: JournalLocation,
): Promise<PendingMigration[]> {
  let isPending: (migration: LocalMigration) => boolean;
  if (folder.line === DRIZZLE_LINE.v045) {
    const last = await lastApplied(client, journal);
    isPending = (migration) => migration.file.folderMillis > last;
  } else {
    const { applied } = await appliedByName(client, folder, journal);
    isPending = (migration) => !applied.has(migration.tag);
  }
  return folder.migrations.filter(isPending).map((migration) => ({
    ...migration,
    directives: readDirectives(migration.tag, migration.file.sql.join('--> statement-breakpoint')),
  }));
}
