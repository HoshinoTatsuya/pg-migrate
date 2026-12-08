import { DRIZZLE_LINE } from './constants/drizzle-line.constant';
import { REFUSAL_REASON } from './constants/refusal-reason.constant';
import { drizzleAdapter } from './drizzle-adapter';
import { folderLine } from './folder-line';
import { readJournalFile } from './read-journal-file';
import { RefusalError } from './refusal.error';
import type { MigrationsFolder } from './types/migrations-folder.type';

/** `readMigrationsFolder` without turning its plain failures into folder refusals. */
export function readFolderMigrations(migrationsFolder: string): MigrationsFolder {
  const line = folderLine(migrationsFolder);
  const drizzle = drizzleAdapter();
  if (line === DRIZZLE_LINE.v045 && drizzle.line === DRIZZLE_LINE.v1) {
    throw new RefusalError(
      REFUSAL_REASON.folder,
      `migrations folder ${migrationsFolder} is in the drizzle-kit 0.x layout (meta/_journal.json), but the installed ` +
        'drizzle-orm is 1.x, which refuses it. Convert the folder with drizzle-kit up (drizzle-kit 1.x) and deploy the ' +
        'result; the first run upgrades the migrations table in place',
    );
  }
  if (line === DRIZZLE_LINE.v1 && drizzle.line === DRIZZLE_LINE.v045) {
    throw new RefusalError(
      REFUSAL_REASON.folder,
      `migrations folder ${migrationsFolder} is in the drizzle-kit 1.x layout (<timestamp>_<name>/migration.sql), but ` +
        'the installed drizzle-orm is 0.45, which reads only meta/_journal.json: install drizzle-orm 1.x together with drizzle-kit 1.x',
    );
  }
  const files = drizzle.readMigrationFiles(migrationsFolder);
  if (line === DRIZZLE_LINE.v045) {
    const journal = readJournalFile(migrationsFolder);
    if (journal.entries.length === 0 && files.length === 0) {
      // As refused as an empty folder: "nothing to apply" against a journal with no entries is a deploy from
      // the wrong folder (or before the first drizzle-kit generate) reported as success.
      throw new RefusalError(
        REFUSAL_REASON.folder,
        `migrations folder ${migrationsFolder} has no migrations: meta/_journal.json lists no entries. ` +
          'Is migrationsFolder the drizzle-kit `out` folder, and was drizzle-kit generate run?',
      );
    }
    return {
      path: migrationsFolder,
      line,
      migrations: files.map((file, index) => {
        const tag = journal.entries[index]?.tag ?? `#${index}`;
        return { index, tag, file: { ...file, name: tag } };
      }),
    };
  }
  return {
    path: migrationsFolder,
    line,
    migrations: files.map((file, index) => {
      const name = file.name ?? '';
      if (!/^\d{14}/.test(name) || !Number.isFinite(file.folderMillis)) {
        throw new RefusalError(
          REFUSAL_REASON.folder,
          `migration folder ${name} in ${migrationsFolder}: the name must start with the 14-digit UTC timestamp ` +
            '(YYYYMMDDhhmmss_name, as drizzle-kit 1.x writes it); drizzle reads the timestamp from it',
        );
      }
      return { index, tag: name, file: { ...file, name } };
    }),
  };
}
