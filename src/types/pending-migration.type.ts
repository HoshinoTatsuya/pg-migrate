import type { LocalMigration } from './local-migration.type';
import type { MigrationDirectives } from './migration-directives.type';

/** A pending migration: a folder migration with its header, which says how to apply it. */
export interface PendingMigration extends LocalMigration {
  readonly directives: MigrationDirectives;
  /** An earlier run stopped halfway: the row it left and how many first statements are applied. */
  readonly resume?: { readonly id: number; readonly applied: number } | undefined;
}
