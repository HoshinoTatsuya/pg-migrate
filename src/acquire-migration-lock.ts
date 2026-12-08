import type { Client } from 'pg';

import { abortableDelay } from './abortable-delay';
import { LOCK_KEY_SQL, type LockKeyHash } from './constants/lock-key-hash.constant';
import { MIGRATE_DEFAULTS } from './constants/migrate-defaults.constant';
import { describeLockHolder } from './describe-lock-holder';
import { LockWaitExceededError } from './lock-wait-exceeded.error';
import type { MigrateOptions } from './types/migrate-options.type';

/**
 * Migration advisory lock with a wait ceiling. `pg_try_advisory_lock` never waits, so the
 * wait is this poll loop and `lock_timeout` cannot cut it short in any order of the settings. A waiting
 * run holds no tables, but it must not wait forever: the holder may be a hung session of a crashed host. Every LOCK_REPORT_EVERY_MS a line with the
 * holder (pid, application, state, start); at the ceiling, a refusal naming it.
 */
export async function acquireMigrationLock(
  client: Client,
  options: MigrateOptions,
  hash: LockKeyHash,
  pollMs: number,
): Promise<void> {
  const waitMs = options.lockWaitMs ?? MIGRATE_DEFAULTS.LOCK_WAIT_MS;
  const startedAt = Date.now();
  let reportedAt = Number.NEGATIVE_INFINITY;
  for (;;) {
    const { rows } = await client.query<{ locked: boolean }>(
      `SELECT pg_try_advisory_lock(${LOCK_KEY_SQL[hash]}) AS locked`,
      [options.lockKey],
    );
    if (rows[0]?.locked === true) {
      return;
    }
    const waited = Date.now() - startedAt;
    const holder = await describeLockHolder(client, options.lockKey, hash);
    if (waited >= waitMs) {
      throw new LockWaitExceededError(
        `Migrations not applied: migration lock "${options.lockKey}" held longer than ${waitMs} ms — ${holder}. ` +
          'If the holder is hung: SELECT pg_terminate_backend(<pid>) and repeat the deploy.',
      );
    }
    if (Date.now() - reportedAt >= MIGRATE_DEFAULTS.LOCK_REPORT_EVERY_MS) {
      options.log(
        `waiting for migration lock "${options.lockKey}" (${Math.round(waited / 1000)} s): ${holder}`,
      );
      reportedAt = Date.now();
    }
    await abortableDelay(pollMs, options.signal);
  }
}
