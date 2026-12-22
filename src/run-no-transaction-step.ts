import type { Client } from 'pg';

import { checkSkippedIndex } from './check-skipped-index';
import { DRIZZLE_LINE } from './constants/drizzle-line.constant';
import { LEFTOVER_INDEX_NAME } from './constants/leftover-index-name.constant';
import { drizzleStatements } from './drizzle-statements';
import { journalTracksStatements } from './journal-tracks-statements';
import { listInvalidIndexes } from './list-invalid-indexes';
import { MigrationStepError } from './migration-step.error';
import { parseCreateIndexIfNotExists } from './parse-create-index-if-not-exists';
import { partitionedIndexAdvice } from './partitioned-index-advice';
import { qualifiedIndexName } from './qualified-index-name';
import { quoteIdent } from './quote-ident';
import { recordInJournal } from './record-in-journal';
import { setLockTimeout } from './set-lock-timeout';
import { StatementProgress } from './statement-progress';
import type { InvalidIndex } from './types/invalid-index.type';
import type { PendingMigration } from './types/pending-migration.type';
import type { StepContext } from './types/step-context.type';
import { withoutLeadingComments } from './without-leading-comments';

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
 *  - A `CREATE INDEX … IF NOT EXISTS` that Postgres skipped (NOTICE 42P07) is checked on its own
 *    (`checkSkippedIndex`): the relation it found must be a valid index with the definition the statement
 *    describes, in whatever schema the table is. `IF NOT EXISTS` compares names only, so a valid index with
 *    another definition (non-unique, another column) would otherwise be recorded as the one the migration
 *    builds, and the INVALID check covers only its schemas. A skip of a statement this check cannot read is
 *    a refusal too.
 *  - Failure: INVALID indexes that did not exist before the step go into the step error (a repeat
 *    is impossible because of them), and with `cleanupInvalidIndexes` they are removed with
 *    `DROP INDEX CONCURRENTLY`, and the repeat builds them again.
 *  - `-- drizzle:no-transaction` in a table that tracks statements (drizzle-orm rc.7 and later): every statement is
 *    recorded as it is applied (`StatementProgress`), and a migration an earlier run left halfway starts at
 *    its first remaining statement. There a skipped index is checked before its statement is recorded: the
 *    next run would not come back to it. Only on 1.x: drizzle-orm 0.45 takes a halfway row as applied.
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
      (index) =>
        !before.has(key(index)) &&
        index.builtByPid === null &&
        // `CREATE INDEX … ON ONLY` leaves nothing when it fails, so an INVALID index of a partitioned table is the
        // work of a statement that is applied and recorded: the next run needs it.
        !(index.partitioned && progress !== undefined),
    );
  const tracked =
    context.line === DRIZZLE_LINE.v1 &&
    migration.directives.drizzleNoTransaction === true &&
    (await journalTracksStatements(client, context.journal))
      ? drizzleStatements(migration.file)
      : undefined;
  const progress =
    tracked === undefined
      ? undefined
      : await StatementProgress.open(
          client,
          context.journal,
          migration.file,
          tracked.hashes,
          migration.resume?.id,
        );
  const statements = tracked?.sql ?? migration.file.sql;
  const skipProblem = async (statement: string): Promise<string | undefined> => {
    const parsed = parseCreateIndexIfNotExists(statement);
    const problem =
      parsed === undefined
        ? 'pg-migrate could not read the statement to check what it skipped; write it as CREATE [UNIQUE] INDEX ' +
          '[CONCURRENTLY] IF NOT EXISTS name ON table … without comments inside'
        : await checkSkippedIndex(client, parsed, context.lockTimeoutMs);
    return problem === undefined
      ? undefined
      : `IF NOT EXISTS skipped ${parsed === undefined ? 'an existing relation' : `the existing ${parsed.name}`}: ${problem}`;
  };
  await setLockTimeout(client, context.noTransactionLockTimeoutMs);
  let failure: unknown;
  // Statements Postgres skipped as "already exists" (42P07): the notice arrives before the statement completes.
  const skipped: string[] = [];
  let skippedNow = false;
  let running = '';
  let recordSql: string | undefined;
  const onNotice = (notice: { code?: string | undefined }): void => {
    if (notice.code === '42P07') {
      skippedNow = true;
    }
  };
  client.on('notice', onNotice);
  try {
    for (const [index, statement] of statements.entries()) {
      if (index < (migration.resume?.applied ?? 0)) {
        continue;
      }
      running = statement;
      if (statement.trim() !== '') {
        skippedNow = false;
        await client.query(statement);
        if (skippedNow && /^\s*CREATE\s+(UNIQUE\s+)?INDEX\b/i.test(withoutLeadingComments(statement))) {
          if (progress === undefined) {
            skipped.push(statement);
          } else {
            const problem = await skipProblem(statement);
            if (problem !== undefined) {
              throw new Error(`not recorded in the journal — ${problem}`);
            }
          }
        }
      }
      try {
        await progress?.applied(index + 1);
      } catch (error) {
        recordSql = progress?.recordSql(index + 1);
        throw error;
      }
    }
  } catch (error) {
    failure = error;
    // The statement itself succeeded when only its record failed: it must not be named as the failed one.
    if (recordSql === undefined) {
      await progress?.failed(running, error);
    }
  } finally {
    client.off('notice', onNotice);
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
      outcome = new MigrationStepError(
        [migration.tag],
        migration.directives.kind,
        failure,
        left,
        migration.tag,
        { continues: progress !== undefined && recordSql === undefined, recordSql },
      );
    } else {
      const problems: string[] = [];
      for (const statement of skipped) {
        const problem = await skipProblem(statement);
        if (problem !== undefined) {
          problems.push(problem);
        }
      }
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
      if (left.length > 0 && progress !== undefined) {
        // Every statement is recorded and none runs again: an index dropped now would never come back.
        for (const index of left) {
          problems.push(
            index.partitioned
              ? partitionedIndexAdvice(index).trim()
              : `INVALID index ${key(index)} remained after the statements; rebuild it, do not drop it: ` +
                  `REINDEX INDEX CONCURRENTLY ${quoteIdent(index.schema)}.${quoteIdent(index.index)}`,
          );
        }
        problems.push('the statements are applied and recorded, and the next run only completes the record');
      } else if (left.length > 0) {
        problems.push(
          `INVALID indexes ${left.map(key).join(', ')} remained after the statements: ` +
            'IF NOT EXISTS skipped an unfinished index with the same name',
        );
      }
      if (problems.length > 0) {
        outcome = new MigrationStepError(
          [migration.tag],
          migration.directives.kind,
          new Error(`not recorded in the journal — ${problems.join('; ')}`),
          progress === undefined ? left : [],
          migration.tag,
          { continues: progress !== undefined },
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
  if (progress === undefined) {
    await recordInJournal(client, context.journal, migration.file, context.line);
  } else {
    try {
      await progress.finish();
    } catch (error) {
      // Every statement is recorded: the next run only completes the row.
      throw new MigrationStepError([migration.tag], migration.directives.kind, error, [], migration.tag, {
        continues: true,
      });
    }
  }
}
