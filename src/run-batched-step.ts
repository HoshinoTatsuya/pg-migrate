import type { Client } from 'pg';

import { abortableDelay } from './abortable-delay';
import { MIGRATE_DEFAULTS } from './constants/migrate-defaults.constant';
import { MigrationStepError } from './migration-step.error';
import { recordInJournal } from './record-in-journal';
import { sqlWithoutLiterals } from './sql-without-literals';
import type { PendingMigration } from './types/pending-migration.type';
import type { StepContext } from './types/step-context.type';

/**
 * A batched migration (backfill): each statement is repeated in autocommit
 * until it touches zero rows; `$1` is the batch size. Each batch is its own
 * short transaction under the common `lock_timeout`: row locks are held for
 * milliseconds, not for the whole backfill. A failure in the middle leaves the finished batches
 * finished, with no journal entry; the next run continues from where it stopped if
 * the statement selects only unprocessed rows (`WHERE … IS NULL LIMIT $1`).
 *
 * "Until zero rows" never ends if the application keeps writing rows the statement selects (new rows
 * inserted with the column still NULL), and nothing in the loop can tell that from a large table. `max=N`
 * caps the runs of each statement: a statement that still changed rows on its N-th run fails the step,
 * with the finished batches kept. Without `max` there is no cap; the progress line every
 * BATCH_REPORT_EVERY batches and `signal` are what show and stop a backfill that does not converge.
 */
export async function runBatchedStep(
  client: Client,
  migration: PendingMigration,
  context: StepContext,
): Promise<{ rows: number; batches: number }> {
  const batchSize = migration.directives.batchSize ?? MIGRATE_DEFAULTS.BATCH_SIZE;
  const pauseMs = migration.directives.pauseMs ?? MIGRATE_DEFAULTS.BATCH_PAUSE_MS;
  let rows = 0;
  let batches = 0;
  try {
    for (const statement of migration.file.sql) {
      if (statement.trim() === '') {
        continue;
      }
      // `$1` in a comment or a string is not a parameter: the server rejects an extra parameter (08P01).
      const parameters = /\$1(?!\d)/.test(sqlWithoutLiterals(statement)) ? [batchSize] : undefined;
      for (let run = 1; ; run += 1) {
        context.signal?.throwIfAborted();
        const result = await client.query(statement, parameters);
        batches += 1;
        const affected = result.rowCount ?? 0;
        rows += affected;
        if (batches % MIGRATE_DEFAULTS.BATCH_REPORT_EVERY === 0) {
          context.log(`migration ${migration.tag}: batches ${batches}, rows ${rows}`);
        }
        if (affected === 0) {
          break;
        }
        if (migration.directives.maxBatches !== undefined && run >= migration.directives.maxBatches) {
          throw new Error(
            `the statement still changed ${affected} row(s) on run ${run} of max=${migration.directives.maxBatches} ` +
              `(${rows} rows in ${batches} batches so far, kept). The last, empty run counts too, so max=${migration.directives.maxBatches} ` +
              `covers at most ${(migration.directives.maxBatches - 1) * batchSize} rows with batch=${batchSize}: if the table has more ` +
              'rows to do, raise max and deploy again; if the application keeps writing rows the statement selects, the ' +
              'backfill never ends — make new rows get the value first (a DEFAULT or the application), then deploy again',
          );
        }
        if (pauseMs > 0) {
          await abortableDelay(pauseMs, context.signal);
        }
      }
    }
  } catch (error) {
    throw new MigrationStepError([migration.tag], migration.directives.kind, error);
  }
  await recordInJournal(client, context.journal, migration.file, context.line);
  return { rows, batches };
}
