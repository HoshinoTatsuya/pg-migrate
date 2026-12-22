import { REFUSAL_REASON } from './constants/refusal-reason.constant';
import { drizzleStatements } from './drizzle-statements';
import { RefusalError } from './refusal.error';
import type { LocalMigration } from './types/local-migration.type';
import type { MigrationDirectives } from './types/migration-directives.type';
import type { PartialMigration } from './types/partial-migration.type';

/**
 * How many statements of a migration that stopped halfway are applied, by drizzle's rule (rc.7 and later): the
 * applied hashes must be the first statements of the file as it is now. Refused, before any change:
 *
 *  - an applied statement was edited, removed or moved since: what is left to run is not known;
 *  - the file no longer starts with `-- drizzle:no-transaction`: drizzle itself would run the whole file again
 *    in a transaction, over the statements already applied.
 */
export function resumePoint(
  migration: LocalMigration,
  directives: MigrationDirectives,
  partial: PartialMigration,
  table: string,
): number {
  const where = `migration ${migration.tag} is partially applied (${partial.applied.length} statement(s), ${table} id ${partial.id})`;
  if (directives.drizzleNoTransaction !== true) {
    throw new RefusalError(
      REFUSAL_REASON.partiallyApplied,
      `${where}, and its file no longer starts with "-- drizzle:no-transaction", so it cannot be continued after them: ` +
        'put the line back as the first line of the file' +
        (partial.applied.length === 0
          ? ` (or, since none of its statements is applied, delete the row to start over: DELETE FROM ${table} WHERE id = ${partial.id})`
          : '') +
        '; nothing was changed',
    );
  }
  const { hashes } = drizzleStatements(migration.file);
  const changed = partial.applied.findIndex((hash, index) => hash !== hashes[index]);
  if (changed !== -1) {
    throw new RefusalError(
      REFUSAL_REASON.partiallyApplied,
      `${where}, and its statement ${changed + 1} is not the one that was applied: the first ` +
        `${partial.applied.length} statement(s) of the file must stay as they were, so that the migration continues after ` +
        'them; restore them and put the fix into the statements that follow; nothing was changed',
    );
  }
  return partial.applied.length;
}
