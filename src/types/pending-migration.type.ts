import type { MigrationMeta } from 'drizzle-orm/migrator';

import type { MigrationDirectives } from './migration-directives.type';

/** A pending migration: journal entry index, tag, drizzle file and header. */
export interface PendingMigration {
  readonly index: number;
  readonly tag: string;
  readonly file: MigrationMeta;
  readonly directives: MigrationDirectives;
}
