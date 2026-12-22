import { readDirectives } from './read-directives';
import type { LocalMigration } from './types/local-migration.type';
import type { MigrationDirectives } from './types/migration-directives.type';

/**
 * The header of a folder migration: drizzle's statements joined back with the breakpoint it split them on. The
 * breakpoint goes on its own line, because drizzle reads the first line after splitting:
 * `-- drizzle:no-transaction --> statement-breakpoint` is the directive too.
 */
export function migrationDirectives(migration: LocalMigration): MigrationDirectives {
  return readDirectives(migration.tag, migration.file.sql.join('\n--> statement-breakpoint'));
}
