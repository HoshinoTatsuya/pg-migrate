import type { DrizzleMigration } from './drizzle-migration.type';

/**
 * A migration of the folder in drizzle's apply order: its position, its tag (the journal tag on 0.45,
 * the folder name on 1.x, which is what drizzle 1.x records as `name`) and drizzle's own reading of it.
 */
export interface LocalMigration {
  readonly index: number;
  readonly tag: string;
  readonly file: DrizzleMigration;
}
