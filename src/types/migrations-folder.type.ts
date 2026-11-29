import type { DrizzleLine } from './drizzle-line.type';
import type { LocalMigration } from './local-migration.type';

/** A migrations folder read the way the installed drizzle-orm reads it. */
export interface MigrationsFolder {
  readonly path: string;
  /** The drizzle line of the folder layout; always the line of the installed drizzle-orm. */
  readonly line: DrizzleLine;
  readonly migrations: readonly LocalMigration[];
}
