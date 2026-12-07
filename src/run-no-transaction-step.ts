import type { Client } from 'pg';

import { LEFTOVER_INDEX_NAME } from './constants/leftover-index-name.constant';
import { listInvalidIndexes } from './list-invalid-indexes';
import { MigrationStepError } from './migration-step.error';
import { qualifiedIndexName } from './qualified-index-name';
import { quoteIdent } from './quote-ident';
import { recordInJournal } from './record-in-journal';
import { setLockTimeout } from './set-lock-timeout';
import type { InvalidIndex } from './types/invalid-index.type';
import type { PendingMigration } from './types/pending-migration.type';
import type { StepContext } from './types/step-context.type';

/**
 * A migration OUTSIDE a transaction: statement by statement in autocommit, then
 * the journal entry.
 *
 *  - Its own `lock_timeout`: `CREATE INDEX CONCURRENTLY` waits for the end of every
 *    transaction that writes to the table or holds an old snapshot. Under the common
 *    ceiling (5 s) it refused on any older writer and left an
 *    INVALID index; its waiting does not block writes.
 *  - Before the journal entry, an INVALID check: `IF NOT EXISTS` skips
 *    an index with that name even if unfinished, and the migration would be recorded
 *    as "applied" with an INVALID index.
 *  - Failure: INVALID indexes that did not exist before the step go into the step error (a repeat
 *    is impossible because of them), and with `cleanupInvalidIndexes` they are removed with
 *    `DROP INDEX CONCURRENTLY`, and the repeat builds them again.
 */
export async function runNoTransactionStep(
  client: Client,
  migration: PendingMigration,
  context: StepContext,
): Promise<void> {
  const key = qualifiedIndexName;
  const before = new Set((await listInvalidIndexes(client, context.invalidIndexSchemas)).map(key));
  // New since the step started and not someone else's build in progress: that one is not left by this
  // step, and cleanupInvalidIndexes must never drop it.
  const fresh = async (): Promise<InvalidIndex[]> =>
    (await listInvalidIndexes(client, context.invalidIndexSchemas)).filter(
      (index) => !before.has(key(index)) && index.builtByPid === null,
    );
  await setLockTimeout(client, context.noTransactionLockTimeoutMs);
  let failure: unknown;
  try {
    for (const statement of migration.file.sql) {
      if (statement.trim() !== '') {
        await client.query(statement);
      }
    }
  } catch (error) {
    failure = error;
  }
  let outcome: MigrationStepError | undefined;
  try {
    if (failure !== undefined) {
      // The catalog was not read (disconnect, timeout): the indexes left behind are unknown;
      // a repeat still happens only after the INVALID check (runMigrations).
      let left = await fresh().catch(() => [] as InvalidIndex[]);
      if (context.cleanupInvalidIndexes && left.length > 0) {
        for (const index of left) {
          const qualified = `${quoteIdent(index.schema)}.${quoteIdent(index.index)}`;
          try {
            await client.query(`DROP INDEX CONCURRENTLY IF EXISTS ${qualified}`);
            context.log(
              `migration ${migration.tag}: removed INVALID index ${qualified} left by a failure of a step outside a transaction`,
            );
          } catch (cleanup) {
            // The cleanup failed: the index stays in the step failure (with the tag) instead of
            // being replaced by the raw DROP error.
            context.log(
              `migration ${migration.tag}: INVALID index ${qualified} not removed — ` +
                `${cleanup instanceof Error ? cleanup.message : String(cleanup)}`,
            );
          }
        }
        // Not read again: the known ones stay; "empty" would mean "removed".
        left = await fresh().catch(() => left);
      }
      outcome = new MigrationStepError([migration.tag], migration.directives.kind, failure, left);
    } else {
      // All INVALID indexes of the schemas, not only new ones: IF NOT EXISTS also skips
      // an unfinished index left over from a previous attempt or from someone else's operation.
      // Not counted: a rebuild leftover, an index listed in ignoreInvalidIndexes, and one another session
      // is building right now. That build holds SHARE UPDATE EXCLUSIVE on its table for its whole run, so
      // a statement of this step on the same table (CREATE INDEX with or without CONCURRENTLY) waits for
      // it to finish instead of skipping it by name.
      const left = (await listInvalidIndexes(client, context.invalidIndexSchemas)).filter(
        (index) =>
          !LEFTOVER_INDEX_NAME.test(index.index) &&
          index.builtByPid === null &&
          !context.ignoreInvalidIndexes.includes(key(index)),
      );
      if (left.length > 0) {
        outcome = new MigrationStepError(
          [migration.tag],
          migration.directives.kind,
          new Error(
            `INVALID indexes ${left.map(key).join(', ')} remained after the statements — not recorded in the journal: ` +
              'IF NOT EXISTS skipped an unfinished index with the same name',
          ),
          left,
        );
      }
    }
  } finally {
    // The session ceiling goes back even after a failure: the following steps are transactional.
    try {
      await setLockTimeout(client, context.lockTimeoutMs);
    } catch (restore) {
      if (failure === undefined && outcome === undefined) {
        // biome-ignore lint/correctness/noUnsafeFinally: a restore failure is the step's only error
        throw restore;
      }
    }
  }
  if (outcome !== undefined) {
    throw outcome;
  }
  await recordInJournal(client, context.journal, migration.file, context.line);
}
