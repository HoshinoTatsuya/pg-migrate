import { deepFreeze } from '../deep-freeze';

/**
 * Why a check refused (`MigrationRunError.reason`), named where the refusal is thrown:
 *
 *  - `options`: an option is out of range or empty;
 *  - `folder`: the migrations folder (missing, both layouts or none, the layout of the other drizzle line,
 *    a bad migration header, timestamps out of order, no supported drizzle-orm installed);
 *  - `invalid-index`: an INVALID index in a checked schema;
 *  - `skipped`: drizzle-orm 0.45 would skip a migration older than the last applied one;
 *  - `out-of-order`: drizzle-orm 1.x would apply a migration older than the last applied one;
 *  - `journal-rows`: rows of the migrations table that match no migration of the folder;
 *  - `partially-applied`: a `-- drizzle:no-transaction` migration stopped halfway, and its file changed so that it
 *    cannot be continued;
 *  - `lock-held-elsewhere`: the lock is taken, but not by this session (a pooler in transaction mode);
 *  - `hook-transaction`: a hook left a transaction open or aborted;
 *  - `phase`: phase contract with earlier migrations not applied;
 *  - `snapshot`: drift check: the drizzle-kit snapshots cannot be rebuilt;
 *  - `nothing-applied`: drift check: the journal has none of the folder's migrations.
 */
export const REFUSAL_REASON = {
  options: 'options',
  folder: 'folder',
  invalidIndex: 'invalid-index',
  skipped: 'skipped',
  outOfOrder: 'out-of-order',
  journalRows: 'journal-rows',
  partiallyApplied: 'partially-applied',
  lockHeldElsewhere: 'lock-held-elsewhere',
  hookTransaction: 'hook-transaction',
  phase: 'phase',
  snapshot: 'snapshot',
  nothingApplied: 'nothing-applied',
} as const;

deepFreeze(REFUSAL_REASON);
