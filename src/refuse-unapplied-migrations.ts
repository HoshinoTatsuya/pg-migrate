import type { Client } from 'pg';

import { DRIZZLE_LINE } from './constants/drizzle-line.constant';
import { refuseHalfwayRows } from './refuse-halfway-rows';
import { refuseOutOfOrder } from './refuse-out-of-order';
import { refuseSkippedInJournal } from './refuse-skipped-in-journal';
import type { AppliedByName } from './types/applied-by-name.type';
import type { JournalLocation } from './types/journal-location.type';
import type { MigrationsFolder } from './types/migrations-folder.type';

/**
 * The refusal on migrations drizzle would not apply in order, for the folder's line: skipped on every deploy on
 * 0.45 (`refuseSkippedInJournal`), applied out of order on 1.x (`refuseOutOfOrder`, which also returns what
 * 1.x considers applied). Before any change.
 */
export async function refuseUnappliedMigrations(
  client: Client,
  log: (line: string) => void,
  folder: MigrationsFolder,
  journal: JournalLocation,
  allowOutOfOrder: boolean,
): Promise<AppliedByName | undefined> {
  if (folder.line === DRIZZLE_LINE.v045) {
    await refuseHalfwayRows(client, journal);
    await refuseSkippedInJournal(client, log, folder, journal);
    return undefined;
  }
  return refuseOutOfOrder(client, log, folder, journal, allowOutOfOrder);
}
