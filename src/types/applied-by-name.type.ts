import type { JournalRows } from './journal-rows.type';
import type { PartialMigration } from './partial-migration.type';

/** What drizzle-orm 1.x considers applied: names (with the hash recorded for each) and the table they came from. */
export interface AppliedByName {
  readonly journal: JournalRows;
  /** Name → recorded hash. For a 0.45 table: the names its upgrade gives the rows. */
  readonly applied: ReadonlyMap<string, string>;
  /** Name → a migration that stopped halfway (drizzle-orm rc.7 and later): not applied, to be continued. */
  readonly partial: ReadonlyMap<string, PartialMigration>;
  /** For a 0.45 table: the names the upgrade writes, row by row; empty otherwise. */
  readonly upgrade: ReadonlyArray<{ readonly id: number; readonly name: string }>;
}
