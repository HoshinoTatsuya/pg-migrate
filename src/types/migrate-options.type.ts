import type { Client } from 'pg';

import type { LockKeyHash } from '../constants/lock-key-hash.constant';
import type { MigrationPhase } from './migration-phase.type';

export interface MigrateOptions {
  /** Advisory lock key: `'<service>:schema-migrations'`. Each service of one database has its own. */
  readonly lockKey: string;
  /**
   * drizzle-kit migrations folder: `meta/_journal.json` + `*.sql` (drizzle-kit 0.x, with drizzle-orm 0.45)
   * or one `<timestamp>_<name>/migration.sql` folder per migration (drizzle-kit 1.x, with drizzle-orm 1.x).
   */
  readonly migrationsFolder: string;
  readonly lockTimeoutMs?: number;
  /** Advisory lock wait ceiling (default MIGRATE_DEFAULTS.LOCK_WAIT_MS). */
  readonly lockWaitMs?: number;
  /**
   * Lock poll interval, ms (default MIGRATE_DEFAULTS.LOCK_POLL_MS):
   * greater than zero and at most TIMER_LIMIT.MAX_DELAY_MS, otherwise a refusal before the lock.
   */
  readonly lockPollMs?: number;
  /**
   * The schema in which INVALID indexes are checked. It does NOT move the
   * migration journal (the journal is `migrationsSchema`): moving it by default would change
   * the journal for those who already set a schema, and drizzle would apply all migrations
   * again. Schema set but `migrationsSchema` not set: a line in the deploy log.
   * A set `migrationsSchema` is checked for INVALID indexes too.
   */
  readonly schema?: string;
  /**
   * Under the lock, BEFORE the migrations: baseline adoption (marking the base migration) and
   * anything else that must run in the same session that holds the lock.
   */
  readonly beforeMigrate?: (client: Client) => Promise<void>;
  /** Under the lock, AFTER the migrations: for example, a schema catalog check. */
  readonly afterMigrate?: (client: Client) => Promise<void>;
  readonly log: (line: string) => void;
  /**
   * Cancellation (pod SIGTERM, job deadline): interrupts the lock wait and does not let
   * the migrations start. A migration already running is not interrupted by drizzle: the
   * server rolls it back together with the session if the caller closes the connection.
   */
  readonly signal?: AbortSignal;
  /** Lock number from the key: `hashtext` (default, 32 bits) or `int8` (64 bits). */
  readonly lockKeyHash?: LockKeyHash;
  /**
   * Schema and table of the drizzle journal (default `drizzle.__drizzle_migrations`).
   * The default journal is shared by all services of the database that did not set one, and
   * drizzle applies only migrations NEWER than the last journal entry: a service's migration
   * older than someone else's last entry is silently skipped. Services
   * sharing a database need their own journal.
   */
  readonly migrationsSchema?: string;
  readonly migrationsTable?: string;
  /**
   * Migrator session ceilings, ms (integers > 0); not set by default:
   * a data migration legitimately runs for minutes. Under PgBouncer in session mode or
   * directly; in transaction mode the migrator does not work at all (session lock).
   */
  readonly statementTimeoutMs?: number;
  readonly idleInTransactionTimeoutMs?: number;
  /**
   * Retry of migrations that failed on `lock_timeout` (55P03): another transaction
   * held the table. A step's transaction is rolled back entirely; a step outside a transaction
   * is not, and if it left an INVALID index there will be no retry (IF NOT EXISTS
   * would skip the unfinished index) until it is removed by hand or by the
   * `cleanupInvalidIndexes` option. Before each retry: an INVALID index check.
   * Off by default: the deploy refuses at once, as before 0.4.0.
   * Pause: `backoffMs × 2^(attempt−1)` with jitter.
   */
  readonly lockTimeoutRetry?: { readonly attempts: number; readonly backoffMs: number };
  /**
   * More schemas to check for INVALID indexes before the migrations, on top of `schema` and
   * `migrationsSchema`: a service's tables can live in a third schema too.
   */
  readonly invalidIndexSchemas?: readonly string[];
  /**
   * INVALID indexes that are not refused, as `schema.index` (unquoted): an index of a partitioned table
   * while its partitions are being attached (`CREATE INDEX … ON ONLY`, INVALID until the last
   * `ATTACH PARTITION`), or one being fixed by hand. Each gets a log line on every run. They are not
   * checked before a step outside a transaction is recorded either, so do not list an index that a
   * migration of the folder builds. An index another session is building right now is never refused and
   * need not be listed. Empty (the default): every other INVALID index refuses the deploy.
   */
  readonly ignoreInvalidIndexes?: readonly string[];
  /**
   * `lock_timeout` of steps OUTSIDE a transaction, ms (default
   * `MIGRATE_DEFAULTS.NO_TRANSACTION_LOCK_TIMEOUT_MS`, 10 min). `CREATE INDEX
   * CONCURRENTLY` waits for the end of every transaction that writes to the table or holds
   * an old snapshot; under the shared `lockTimeoutMs` it failed on any writer
   * older than the ceiling and left an INVALID index. Waiting for CIC does not block writes.
   */
  readonly noTransactionLockTimeoutMs?: number;
  /**
   * Remove INVALID indexes left by a failed step outside a transaction
   * (`DROP INDEX CONCURRENTLY`), so that a `lockTimeoutRetry` retry builds them
   * again. Only indexes that did not exist before the step are removed. Off by
   * default: a refusal with the cleanup command in its text.
   */
  readonly cleanupInvalidIndexes?: boolean;
  /**
   * Each transactional migration in its own transaction. By default all
   * pending ones in a row go in one (like drizzle's `migrate`): the `ACCESS EXCLUSIVE`
   * of an early migration is held for the whole backfill of a later one. With the option, a failure
   * of a later one does not roll back the earlier ones: they stay applied and recorded in the journal.
   */
  readonly transactionPerMigration?: boolean;
  /**
   * Run phase (expand/contract, `MIGRATION_PHASE`). `expand` runs before the code
   * rollout: everything up to the first pending contract migration (marker
   * `-- pg-migrate:phase=contract`) is applied, it and the following ones are deferred. `contract`
   * runs after the rollout: a refusal if there are unapplied migrations before a contract migration
   * (the code was rolled out without them). Not set: phases are not considered.
   */
  readonly phase?: MigrationPhase;
  /** A migration longer than this gets a warning line (default `MIGRATE_DEFAULTS.SLOW_MIGRATION_MS`). */
  readonly slowMigrationMs?: number;
  /**
   * drizzle-orm 1.x only: apply pending migrations that are older than the last applied one (a branch
   * merged after a newer one), in folder order, with a log line. drizzle 1.x applies them silently;
   * pg-migrate refuses by default, naming them. No effect on 0.45, where drizzle would skip such a
   * migration on every 0.45 deploy and pg-migrate always refuses.
   */
  readonly allowOutOfOrder?: boolean;
}
