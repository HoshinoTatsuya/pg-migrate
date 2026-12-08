import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { DRIZZLE_LINE } from './constants/drizzle-line.constant';
import { REFUSAL_REASON } from './constants/refusal-reason.constant';
import { RefusalError } from './refusal.error';
import type { DrizzleLine } from './types/drizzle-line.type';

/**
 * Which drizzle-kit wrote the folder: `meta/_journal.json` is 0.x (`0.45`), subfolders with a
 * `migration.sql` are 1.x (`1`), counted the way drizzle-orm 1.x counts them. Both at once (a
 * half-finished `drizzle-kit up`, or a 0.x folder someone copied 1.x migrations into) and neither are a
 * refusal: each line's drizzle would read only its half, and the other half would never be applied.
 */
export function folderLine(migrationsFolder: string): DrizzleLine {
  if (!existsSync(migrationsFolder)) {
    throw new RefusalError(REFUSAL_REASON.folder, `migrations folder ${migrationsFolder} does not exist`);
  }
  const journal = existsSync(join(migrationsFolder, 'meta', '_journal.json'));
  const folders = readdirSync(migrationsFolder).filter((name) =>
    existsSync(join(migrationsFolder, name, 'migration.sql')),
  );
  if (journal && folders.length > 0) {
    throw new RefusalError(
      REFUSAL_REASON.folder,
      `migrations folder ${migrationsFolder} has both layouts: meta/_journal.json (drizzle-kit 0.x) and ` +
        `${folders.length} migration folder(s) of drizzle-kit 1.x (${folders.slice(0, 3).join(', ')}). drizzle-orm 0.45 ` +
        'reads only the journal and drizzle-orm 1.x refuses the journal: finish the conversion with drizzle-kit up ' +
        '(it moves every journal entry into its own folder and removes meta/), or remove the folders that do not belong',
    );
  }
  if (journal) {
    return DRIZZLE_LINE.v045;
  }
  if (folders.length > 0) {
    return DRIZZLE_LINE.v1;
  }
  throw new RefusalError(
    REFUSAL_REASON.folder,
    `migrations folder ${migrationsFolder} has no migrations: neither meta/_journal.json (drizzle-kit 0.x) nor ` +
      '<timestamp>_<name>/migration.sql folders (drizzle-kit 1.x). Is migrationsFolder the drizzle-kit `out` folder?',
  );
}
