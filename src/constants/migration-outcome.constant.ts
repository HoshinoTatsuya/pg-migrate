import { deepFreeze } from '../deep-freeze';

/**
 * How a `runMigrations` failure ended (`MigrationRunError.outcome`). Decided by the stage the run was in when
 * it failed, never by the error text:
 *
 *  - `refused`: a check refused before the first step started (INVALID index, skipped or out-of-order
 *    migration, folder layout, options …): nothing of the folder was applied by this run;
 *  - `lock-wait-exceeded`: the advisory lock was not obtained within `lockWaitMs`: nothing was done;
 *  - `failed`: a step failed (or a check after the steps); the steps applied before it are listed;
 *  - `unknown`: the connection was lost while a step ran: whether that step committed is not known;
 *  - `interrupted`: the signal stopped the run between steps or while waiting (the state is known);
 *  - `connection-lost`: the connection was lost before any step started: nothing was applied.
 */
export const MIGRATION_OUTCOME = {
  refused: 'refused',
  lockWaitExceeded: 'lock-wait-exceeded',
  failed: 'failed',
  unknown: 'unknown',
  interrupted: 'interrupted',
  connectionLost: 'connection-lost',
} as const;

deepFreeze(MIGRATION_OUTCOME);
