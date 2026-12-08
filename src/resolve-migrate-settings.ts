import { LOCK_KEY_HASH } from './constants/lock-key-hash.constant';
import { MIGRATE_DEFAULTS } from './constants/migrate-defaults.constant';
import { MIGRATION_PHASE } from './constants/migration-phase.constant';
import { REFUSAL_REASON } from './constants/refusal-reason.constant';
import { TIMER_LIMIT } from './constants/timer-limit.constant';
import { postgresTimeoutMs } from './postgres-timeout-ms';
import { RefusalError } from './refusal.error';
import type { MigrateOptions } from './types/migrate-options.type';
import type { MigrationPhase } from './types/migration-phase.type';
import type { ResolvedMigrateSettings } from './types/resolved-migrate-settings.type';

/**
 * Checks the `runMigrations` options BEFORE the lock and before any query: a wrong number
 * refuses here, naming the option, not in the middle of a deploy under the lock.
 */
export function resolveMigrateSettings(options: MigrateOptions): ResolvedMigrateSettings {
  const lockTimeoutMs = postgresTimeoutMs(
    'lockTimeoutMs',
    options.lockTimeoutMs ?? MIGRATE_DEFAULTS.LOCK_TIMEOUT_MS,
  );
  const noTransactionLockTimeoutMs = postgresTimeoutMs(
    'noTransactionLockTimeoutMs',
    options.noTransactionLockTimeoutMs ?? MIGRATE_DEFAULTS.NO_TRANSACTION_LOCK_TIMEOUT_MS,
  );
  if (typeof options.lockKey !== 'string' || options.lockKey.trim() === '') {
    throw new RefusalError(
      REFUSAL_REASON.options,
      'lockKey is empty: services of one database would take the same lock',
    );
  }
  if (options.lockKey !== options.lockKey.trim()) {
    // hashtext does not trim spaces: "k " and "k" are different locks, and two runs
    // of one service with differently written keys would migrate in parallel.
    throw new RefusalError(
      REFUSAL_REASON.options,
      `lockKey with leading or trailing spaces ("${options.lockKey}"): that is a different lock than without them`,
    );
  }
  const lockWaitMs = options.lockWaitMs ?? MIGRATE_DEFAULTS.LOCK_WAIT_MS;
  if (!Number.isInteger(lockWaitMs) || lockWaitMs <= 0) {
    throw new RefusalError(
      REFUSAL_REASON.options,
      `lockWaitMs must be an integer greater than zero, got ${lockWaitMs}`,
    );
  }
  const lockPollMs = options.lockPollMs ?? MIGRATE_DEFAULTS.LOCK_POLL_MS;
  if (!Number.isFinite(lockPollMs) || lockPollMs <= 0 || lockPollMs > TIMER_LIMIT.MAX_DELAY_MS) {
    // setTimeout turns NaN, 0, a negative value and anything above the timer ceiling into
    // 1 ms: waiting for a taken lock would become two database queries per millisecond.
    throw new RefusalError(
      REFUSAL_REASON.options,
      `lockPollMs must be a number greater than zero and at most ${TIMER_LIMIT.MAX_DELAY_MS}, got ${lockPollMs}`,
    );
  }
  const hash = options.lockKeyHash ?? LOCK_KEY_HASH.hashtext;
  if (!Object.values(LOCK_KEY_HASH).includes(hash)) {
    throw new RefusalError(
      REFUSAL_REASON.options,
      `lockKeyHash must be ${Object.values(LOCK_KEY_HASH).join(' | ')}, got ${String(hash)}`,
    );
  }
  const sessionSettings: [string, number][] = [['lock_timeout', lockTimeoutMs]];
  for (const [name, value] of [
    ['statement_timeout', options.statementTimeoutMs],
    ['idle_in_transaction_session_timeout', options.idleInTransactionTimeoutMs],
  ] as const) {
    if (value !== undefined) {
      sessionSettings.push([name, postgresTimeoutMs(name, value)]);
    }
  }
  for (const [name, value] of [
    ['migrationsSchema', options.migrationsSchema],
    ['migrationsTable', options.migrationsTable],
    ['schema', options.schema],
  ] as const) {
    if (value !== undefined && value.trim() === '') {
      throw new RefusalError(REFUSAL_REASON.options, `${name} is empty`);
    }
  }
  const retry = options.lockTimeoutRetry;
  if (
    retry !== undefined &&
    (!Number.isInteger(retry.attempts) ||
      retry.attempts < 1 ||
      !Number.isFinite(retry.backoffMs) ||
      retry.backoffMs < 0 ||
      retry.backoffMs > TIMER_LIMIT.MAX_DELAY_MS)
  ) {
    throw new RefusalError(
      REFUSAL_REASON.options,
      `lockTimeoutRetry: attempts must be an integer ≥ 1, backoffMs from 0 to ${TIMER_LIMIT.MAX_DELAY_MS}, ` +
        `got ${JSON.stringify(retry)}`,
    );
  }
  for (const extra of options.invalidIndexSchemas ?? []) {
    if (extra.trim() === '') {
      throw new RefusalError(REFUSAL_REASON.options, 'invalidIndexSchemas: empty schema name');
    }
  }
  for (const entry of options.ignoreInvalidIndexes ?? []) {
    // Exactly `schema.index` as the catalog spells them: a bare name, a quoted one or one with spaces
    // would never match, and the index it was meant for would still refuse the deploy without a hint why.
    const dot = typeof entry === 'string' ? entry.indexOf('.') : -1;
    if (dot <= 0 || dot === entry.length - 1 || entry !== entry.trim() || entry.includes('"')) {
      throw new RefusalError(
        REFUSAL_REASON.options,
        `ignoreInvalidIndexes: "${String(entry)}" is not schema.index (unquoted, as in pg_namespace and pg_class)`,
      );
    }
  }
  if (
    options.phase !== undefined &&
    !Object.values(MIGRATION_PHASE).includes(options.phase as MigrationPhase)
  ) {
    throw new RefusalError(
      REFUSAL_REASON.options,
      `phase must be ${Object.values(MIGRATION_PHASE).join(' | ')}, got ${String(options.phase)}`,
    );
  }
  const slowMigrationMs = options.slowMigrationMs ?? MIGRATE_DEFAULTS.SLOW_MIGRATION_MS;
  if (!Number.isFinite(slowMigrationMs) || slowMigrationMs <= 0) {
    throw new RefusalError(
      REFUSAL_REASON.options,
      `slowMigrationMs must be a number greater than zero, got ${slowMigrationMs}`,
    );
  }
  const schema = options.schema ?? MIGRATE_DEFAULTS.SCHEMA;
  const journal = {
    schema: options.migrationsSchema ?? MIGRATE_DEFAULTS.JOURNAL_SCHEMA,
    table: options.migrationsTable ?? MIGRATE_DEFAULTS.JOURNAL_TABLE,
  };
  return {
    lockTimeoutMs,
    noTransactionLockTimeoutMs,
    lockPollMs,
    hash,
    sessionSettings,
    schema,
    journal,
    // And the journal schema, if set: services with their own schema set it, and
    // the service tables often live there too. The journal is not moved by this.
    invalidIndexSchemas: [
      ...new Set([schema, options.migrationsSchema ?? schema, ...(options.invalidIndexSchemas ?? [])]),
    ],
    ignoreInvalidIndexes: [...(options.ignoreInvalidIndexes ?? [])],
    attempts: retry?.attempts ?? 1,
    backoffMs: retry?.backoffMs ?? 0,
    slowMigrationMs,
  };
}
