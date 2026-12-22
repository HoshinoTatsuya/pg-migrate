import type { Client } from 'pg';

import { abortableDelay } from './abortable-delay';
import { acquireMigrationLock } from './acquire-migration-lock';
import { applyMigrations } from './apply-migrations';
import { cleanupSession } from './cleanup-session';
import { MIGRATE_DEFAULTS } from './constants/migrate-defaults.constant';
import { STEP_KIND } from './constants/step-kind.constant';
import { halfwayIndexes } from './halfway-indexes';
import { isLockTimeout } from './is-lock-timeout';
import { migrationFailure } from './migration-failure';
import { migrationRunError } from './migration-run-error';
import { MigrationStepError } from './migration-step.error';
import { readMigrationsFolder } from './read-migrations-folder';
import { refuseInvalidIndexes } from './refuse-invalid-indexes';
import { refuseLockHeldElsewhere } from './refuse-lock-held-elsewhere';
import { refuseOpenTransaction } from './refuse-open-transaction';
import { refuseUnappliedMigrations } from './refuse-unapplied-migrations';
import { resolveMigrateSettings } from './resolve-migrate-settings';
import { retryPauseMs } from './retry-pause-ms';
import { schemasCreatedIn } from './schemas-created-in';
import type { MigrateOptions } from './types/migrate-options.type';
import type { MigrationReport } from './types/migration-report.type';
import type { RunProgress } from './types/run-progress.type';
import { upgradeJournalTable } from './upgrade-journal-table';
import { withLostConnection } from './with-lost-connection';

/**
 * Applies drizzle migrations under an advisory lock.
 *
 * The client is one connection (not a pool): the lock is per session, and the checks, the hooks and the
 * migrations themselves must run in the same session that holds it. Order:
 *  0. before any query, the folder is read as the installed drizzle-orm reads it (`readMigrationsFolder`:
 *     a drizzle-kit 0.x folder with drizzle-orm 0.45, a 1.x folder with 1.x, anything else a refusal);
 *  1. the advisory lock: a second run waits for the first instead of applying the same thing;
 *  2. `lock_timeout` AFTER the lock, and after the check that this session holds it: a refused run
 *     (a pooler in transaction mode) leaves no session setting on a pooled server connection. The lock
 *     wait itself is not covered by `lock_timeout` in either order: `pg_try_advisory_lock` never waits,
 *     the wait is the poll loop with its own ceiling (`lockWaitMs`);
 *  3. refusal on INVALID indexes and on a migration drizzle would not apply in order (0.45: a timestamp
 *     older than the last applied one is skipped silently; 1.x: it is applied out of order, refused unless
 *     `allowOutOfOrder`), before any change; on 1.x, then the in-place upgrade of a 0.45 migrations table
 *     (`upgradeJournalTable`, the same one drizzle 1.x makes);
 *  4. beforeMigrate (if it left a transaction open or aborted, a refusal: the steps
 *     would run inside it, and CREATE INDEX CONCURRENTLY would fail with 25001) →
 *     the skip check again (the hook may have written the journal) →
 *     migrations (a 55P03 repeat, with an INVALID check before each one) →
 *     INVALID check after → afterMigrate;
 *  5. in finally, RESET of the ceilings and the lock release: the client may not be the
 *     last user of the session. A transaction the hook left
 *     aborted or open is rolled back by the cleanup first.
 *
 * For the duration of the run the client has an `'error'` handler: the server closing the session
 * while no query is active (pg_terminate_backend, restart, failover)
 * without a listener crashes the process. The cause of the disconnect is a line in the refusal.
 *
 * Returns a report: the steps with their duration, the migrations deferred until phase contract and whether
 * the journal table was upgraded. Every failure is a `MigrationRunError`: `outcome` (refused before any change,
 * lock wait exceeded, failed in a step, unknown after a lost connection, interrupted), `reason` of a refusal,
 * the steps `applied` before it and the `failedStep`; the message is the one the run always gave and `cause`
 * the original failure.
 */
export async function runMigrations(client: Client, options: MigrateOptions): Promise<MigrationReport> {
  const progress: RunProgress = {
    stepStarted: false,
    stepRunning: false,
    applied: [],
    journalUpgraded: false,
    lost: undefined,
    wrappers: new WeakSet(),
  };
  try {
    const settings = resolveMigrateSettings(options);
    const startedAt = performance.now();
    if (settings.schema !== MIGRATE_DEFAULTS.SCHEMA && options.migrationsSchema === undefined) {
      // `schema` does not move the journal: moving would silently change the journal for those who
      // have already set the schema, and drizzle would apply all migrations again to an empty one.
      // The default journal is shared by all services of the database with the default journal,
      // and drizzle skips a migration older than the last journal entry, even someone else's.
      options.log(
        `schema ${settings.schema}, but the migration journal is ${settings.journal.schema}.${settings.journal.table} ` +
          '(drizzle default, shared by the services of the database); a separate journal is the migrationsSchema option',
      );
    }
    const folder = readMigrationsFolder(options.migrationsFolder);
    // The schemas the folder creates are the application's too: checked for INVALID indexes without listing them.
    const invalidIndexSchemas = [...new Set([...settings.invalidIndexSchemas, ...schemasCreatedIn(folder)])];
    const allowOutOfOrder = options.allowOutOfOrder === true;
    options.signal?.throwIfAborted();
    const onError = (error: Error): void => {
      if (progress.lost === undefined) {
        progress.lost = error;
        options.log(`migrator connection closed: ${error.message}`);
      }
    };
    client.on('error', onError);
    try {
      await acquireMigrationLock(client, options, settings.hash, settings.lockPollMs);
      let report: MigrationReport;
      try {
        await refuseLockHeldElsewhere(client, options.lockKey, settings.hash);
        // SET does not accept parameters; set_config sets the same session parameter.
        for (const [name, value] of settings.sessionSettings) {
          await client.query('SELECT set_config($1, $2, false)', [name, `${value}ms`]);
        }
        // The leftover line is once per run: the checks before, between repeats and after
        // see the same leftover, and without tracking it was printed once for each.
        const announced = new Set<string>();
        const announceOnce = (line: string): void => {
          if (!announced.has(line)) {
            announced.add(line);
            options.log(line);
          }
        };
        const refuseInvalid = async (): Promise<void> => {
          const halfway = await halfwayIndexes(client, folder, settings.journal);
          for (const schema of invalidIndexSchemas) {
            await refuseInvalidIndexes(client, announceOnce, schema, settings.ignoreInvalidIndexes, halfway);
          }
        };
        await refuseInvalid();
        // The same check runs again after the hook: its lines (edited, out of order) once per run.
        const applied = await refuseUnappliedMigrations(
          client,
          announceOnce,
          folder,
          settings.journal,
          allowOutOfOrder,
        );
        if (applied !== undefined) {
          progress.journalUpgraded ||= await upgradeJournalTable(client, applied, options.log);
        }
        await options.beforeMigrate?.(client);
        await refuseOpenTransaction(client, 'beforeMigrate');
        options.signal?.throwIfAborted();
        // The hook (marking the base migration) writes to the journal: a skip may have appeared after the first check.
        const afterHook = await refuseUnappliedMigrations(
          client,
          announceOnce,
          folder,
          settings.journal,
          allowOutOfOrder,
        );
        if (afterHook !== undefined) {
          // The hook may have created the table itself, in the 0.45 shape.
          progress.journalUpgraded ||= await upgradeJournalTable(client, afterHook, options.log);
        }
        let done: Awaited<ReturnType<typeof applyMigrations>> | undefined;
        for (let attempt = 1; done === undefined; attempt += 1) {
          try {
            done = await applyMigrations(client, folder, {
              journal: settings.journal,
              line: folder.line,
              log: options.log,
              lockTimeoutMs: settings.lockTimeoutMs,
              noTransactionLockTimeoutMs: settings.noTransactionLockTimeoutMs,
              invalidIndexSchemas,
              ignoreInvalidIndexes: settings.ignoreInvalidIndexes,
              cleanupInvalidIndexes: options.cleanupInvalidIndexes === true,
              transactionPerMigration: options.transactionPerMigration === true,
              phase: options.phase,
              slowMigrationMs: settings.slowMigrationMs,
              signal: options.signal,
              onStepStart: () => {
                progress.stepStarted = true;
                progress.stepRunning = true;
              },
              onStep: (step) => {
                progress.stepRunning = false;
                progress.applied.push(step);
              },
            });
          } catch (error) {
            const step = error instanceof MigrationStepError ? error : undefined;
            // A step outside a transaction left an INVALID index: a repeat with IF NOT EXISTS
            // would skip it and record the migration as applied.
            const leftInvalid = (step?.leftInvalidIndexes.length ?? 0) > 0;
            // Only a step outside a transaction has its own ceiling; a batched one runs under the common one.
            const waitedMs =
              step?.kind === STEP_KIND.noTransaction
                ? settings.noTransactionLockTimeoutMs
                : settings.lockTimeoutMs;
            // Applied and not recorded: a repeat would run that statement again.
            const unrecorded = step?.recordSql !== undefined;
            if (attempt >= settings.attempts || !isLockTimeout(error) || leftInvalid || unrecorded) {
              const failure = migrationFailure(error, waitedMs);
              progress.wrappers.add(failure);
              throw failure;
            }
            // The failed attempt is over (rolled back, or outside a transaction and reported): nothing runs.
            progress.stepRunning = false;
            const pause = retryPauseMs(attempt, settings.backoffMs, Math.random);
            const outside = step !== undefined && step.kind !== STEP_KIND.transaction;
            options.log(
              `migration ${step?.tags.join(', ') ?? ''} waited for a lock longer than ` +
                `${waitedMs} ms ` +
                `(attempt ${attempt} of ${settings.attempts}) — ` +
                (outside
                  ? step.continues
                    ? 'step outside a transaction: the statements before the failure stay applied and recorded, the repeat ' +
                      'continues after them, no INVALID indexes left'
                    : 'step outside a transaction: the statements before the failure stay applied, not recorded in the journal, ' +
                      'no INVALID indexes left'
                  : step?.endsTransaction
                    ? 'a file of the step ends the transaction itself, what it committed stays'
                    : 'its transaction was rolled back entirely') +
                `, repeating in ${Math.round(pause)} ms`,
            );
            await abortableDelay(pause, options.signal);
            // INVALID again before the repeat: a repeat with IF NOT EXISTS would skip an unfinished index.
            await refuseInvalid();
          }
        }
        // And after: the same schemas as before. The migration is recorded as applied: the index must be intact.
        // The refusal says so: its usual text ("rebuild before the deploy") reads as if nothing had been applied.
        try {
          await refuseInvalid();
        } catch (error) {
          throw new Error(
            `the migrations of this run are applied and recorded, and after them the INVALID-index check found: ` +
              `${error instanceof Error ? error.message : String(error)} (an index build by another session that failed ` +
              'while this run went on leaves such an index; nothing of this run needs to be repeated)',
            { cause: error },
          );
        }
        await options.afterMigrate?.(client);
        options.log('migrations applied');
        report = {
          steps: done.steps,
          deferred: done.deferred,
          durationMs: performance.now() - startedAt,
          journalUpgraded: progress.journalUpgraded,
        };
      } catch (error) {
        await cleanupSession(client, settings.sessionSettings, settings.hash, options.lockKey, true);
        throw error;
      }
      await cleanupSession(client, settings.sessionSettings, settings.hash, options.lockKey, false);
      return report;
    } catch (error) {
      const extended = withLostConnection(error, progress.lost);
      if (extended !== error && typeof extended === 'object' && extended !== null) {
        progress.wrappers.add(extended);
      }
      throw extended;
    } finally {
      client.off('error', onError);
    }
  } catch (error) {
    throw migrationRunError(error, progress, options.signal);
  }
}
