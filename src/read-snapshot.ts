import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { REFUSAL_REASON } from './constants/refusal-reason.constant';
import { readJournalFile } from './read-journal-file';
import { RefusalError } from './refusal.error';
import type { DrizzleSnapshot } from './types/drizzle-snapshot.type';
import type { LocalMigration } from './types/local-migration.type';
import type { MigrationsFolder } from './types/migrations-folder.type';

/**
 * The drizzle-kit 0.x snapshot written together with a migration: `meta/<idx>_snapshot.json`. A missing or
 * unreadable snapshot is a refusal of the drift check (`snapshot`): there is nothing to compare with.
 */
export function readSnapshot(folder: MigrationsFolder, migration: LocalMigration): DrizzleSnapshot {
  const idx = readJournalFile(folder.path).entries[migration.index]?.idx ?? migration.index;
  try {
    return JSON.parse(
      readFileSync(join(folder.path, 'meta', `${String(idx).padStart(4, '0')}_snapshot.json`), 'utf8'),
    ) as DrizzleSnapshot;
  } catch (error) {
    throw new RefusalError(REFUSAL_REASON.snapshot, error instanceof Error ? error.message : String(error), {
      cause: error,
    });
  }
}
