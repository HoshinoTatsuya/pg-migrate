import type { PendingIndex } from './pending-index.type';

/** Indexes that statements of migrations not recorded as applied create, as `schema.index` (`halfwayIndexes`). */
export interface HalfwayIndexes {
  /** By an applied statement of a migration that stopped halfway. */
  readonly built: ReadonlySet<string>;
  /** By a statement of such a migration the next run still has to apply. */
  readonly remaining: ReadonlySet<string>;
  /** By a `CREATE INDEX` without `IF NOT EXISTS` of a migration that is not applied at all. */
  readonly pending?: ReadonlyMap<string, PendingIndex>;
}
