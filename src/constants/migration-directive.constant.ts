import { deepFreeze } from '../deep-freeze';

/**
 * Migration file header lines (consecutive from the first line) that
 * pg-migrate reads. An unknown line with the `-- pg-migrate:` prefix is a refusal: a typo
 * in `batched` would silently run the backfill as one UPDATE over the whole table.
 */
export const MIGRATION_DIRECTIVE = {
  prefix: '-- pg-migrate:',
  /** Outside a transaction, statement by statement (`CREATE INDEX CONCURRENTLY`). Same as `NO_TRANSACTION_MARKER`. */
  noTransaction: 'no-transaction',
  /**
   * In batches: each statement is repeated in autocommit until it touches zero
   * rows; `$1` in the statement is the batch size. Parameters: `batch=1000 pause=50 max=200`
   * (`max`: at most that many runs of each statement, the final empty one included).
   */
  batched: 'batched',
  /** `phase=expand` or `phase=contract`. */
  phase: 'phase',
} as const;

deepFreeze(MIGRATION_DIRECTIVE);
