import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { readJournalFile } from './read-journal-file';
import type { DrizzleSnapshot } from './types/drizzle-snapshot.type';
import type { LocalMigration } from './types/local-migration.type';
import type { MigrationsFolder } from './types/migrations-folder.type';

/** The drizzle-kit 0.x snapshot written together with a migration: `meta/<idx>_snapshot.json`. */
export function readSnapshot(folder: MigrationsFolder, migration: LocalMigration): DrizzleSnapshot {
  const idx = readJournalFile(folder.path).entries[migration.index]?.idx ?? migration.index;
  return JSON.parse(
    readFileSync(join(folder.path, 'meta', `${String(idx).padStart(4, '0')}_snapshot.json`), 'utf8'),
  ) as DrizzleSnapshot;
}
