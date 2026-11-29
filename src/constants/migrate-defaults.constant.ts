import { deepFreeze } from '../deep-freeze';

export const MIGRATE_DEFAULTS = {
  /**
   * Ceiling for a migration waiting for a table lock. Without a ceiling, someone else's open
   * transaction (a dump, a forgotten psql session) would hold the migrator, and the migrator would hold everything
   * it has already locked, indefinitely: every application query to that table would queue
   * up behind it.
   */
  LOCK_TIMEOUT_MS: 5_000,
  /**
   * Ceiling for waiting for the migration advisory lock (a second run waits for the first).
   * The first honestly working run lasts minutes; an hour is no longer waiting
   * but a hung holder (a session of a crashed host lives until TCP keepalive, ~2 h).
   * Without a ceiling the deploy hung until the CI timeout and stayed silent.
   */
  LOCK_WAIT_MS: 15 * 60_000,
  /** How often to ask for the lock and print who holds it. */
  LOCK_POLL_MS: 2_000,
  LOCK_REPORT_EVERY_MS: 30_000,
  /**
   * Lock wait ceiling for steps OUTSIDE a transaction (`CREATE INDEX
   * CONCURRENTLY`): CIC waits for the end of every transaction that writes to the table
   * or holds an old snapshot, and under the common `lock_timeout` (5 s) it refused on
   * any writer older than the ceiling, leaving an INVALID index. Its waiting does not
   * block writes (SHARE UPDATE EXCLUSIVE), so the ceiling is minutes.
   */
  NO_TRANSACTION_LOCK_TIMEOUT_MS: 10 * 60_000,
  /** Batch size and pause between batches of a `batched` migration. */
  BATCH_SIZE: 1_000,
  BATCH_PAUSE_MS: 50,
  /** How often to log the progress of a batched migration (in batches). */
  BATCH_REPORT_EVERY: 100,
  /** A migration longer than this gets a warning line in the log (the "migrations get longer" trend before an incident). */
  SLOW_MIGRATION_MS: 60_000,
  /**
   * Floor for a connection attempt: if less is left until the deadline, there is no new
   * attempt. An attempt with a ceiling of a few ms achieves nothing and replaces
   * the real failure cause ("password authentication failed") with a timeout.
   */
  MIN_CONNECT_ATTEMPT_MS: 1_000,
  SCHEMA: 'public',
  /** drizzle journal schema when migrationsSchema is not set (drizzle-orm itself decides so). */
  JOURNAL_SCHEMA: 'drizzle',
  JOURNAL_TABLE: '__drizzle_migrations',
} as const;

deepFreeze(MIGRATE_DEFAULTS);
