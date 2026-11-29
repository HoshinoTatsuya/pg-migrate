import type { Client } from 'pg';

import { LOCK_KEY_SQL, type LockKeyHash } from './constants/lock-key-hash.constant';
import { SESSION_TRANSACTION } from './constants/session-transaction.constant';
import { sessionTransaction } from './session-transaction';

/**
 * RESET of the session ceilings and lock release: the client may not be the last
 * user of the session. The cleanup must not overwrite the failure cause: when the
 * connection broke in the middle of a migration, RESET threw "not queryable", and that
 * is what came out instead of the migrationFailure text (external audit 13.11.2026). So when
 * there is an original error, a cleanup failure is swallowed (the server releases the lock together
 * with the session); without an original one, it is the call's error.
 *
 * A hook may have left a transaction open: in an aborted one (25P02) no cleanup step
 * passes, and the lock stayed with a session the caller keeps using; in an
 * open one RESET would be rolled back together with it. Such a transaction is rolled back
 * first, and without an original error that is a refusal: the hook's work in it was not saved.
 * Every step is tried even if the previous one failed; the lock is released last.
 */
export async function cleanupSession(
  client: Client,
  sessionSettings: readonly [string, number][],
  hash: LockKeyHash,
  lockKey: string,
  afterFailure: boolean,
): Promise<void> {
  const failures: unknown[] = [];
  const attempt = async (text: string, values?: unknown[]): Promise<void> => {
    try {
      await client.query(text, values);
    } catch (error) {
      failures.push(error);
    }
  };
  const state = await sessionTransaction(client, failures);
  const leftTransaction = state === SESSION_TRANSACTION.failed || state === SESSION_TRANSACTION.open;
  if (leftTransaction) {
    await attempt('ROLLBACK');
  }
  for (const [name] of sessionSettings) {
    await attempt(`RESET ${name}`);
  }
  await attempt(`SELECT pg_advisory_unlock(${LOCK_KEY_SQL[hash]})`, [lockKey]);
  if (afterFailure) {
    return;
  }
  if (leftTransaction) {
    throw new Error(
      `Migrations applied, but afterMigrate left an ${state === SESSION_TRANSACTION.failed ? 'aborted' : 'unfinished'} ` +
        'transaction: it was rolled back, its changes were not saved. The hook must finish its own transactions (COMMIT/ROLLBACK).',
    );
  }
  if (failures.length > 0) {
    throw failures[0];
  }
}
