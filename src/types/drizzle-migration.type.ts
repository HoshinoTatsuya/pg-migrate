/**
 * A migration as both drizzle lines take it (`MigrationMeta` of `drizzle-orm/migrator`): 1.x requires
 * `name` (the folder name, recorded in the table), 0.45 has no such field and ignores it. For a 0.45
 * folder `name` is the journal tag.
 */
export interface DrizzleMigration {
  readonly sql: string[];
  readonly folderMillis: number;
  readonly hash: string;
  readonly bps: boolean;
  readonly name: string;
}
