import type { LocalMigration } from './local-migration.type';
import type { MigrationDirectives } from './migration-directives.type';

/** A pending migration: a folder migration with its header, which says how to apply it. */
export interface PendingMigration extends LocalMigration {
  readonly directives: MigrationDirectives;
}
