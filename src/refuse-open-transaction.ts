import type { Client } from 'pg';
import { REFUSAL_REASON } from './constants/refusal-reason.constant';
import { SESSION_TRANSACTION } from './constants/session-transaction.constant';
import { RefusalError } from './refusal.error';
import { sessionTransaction } from './session-transaction';

/**
 * The hook returned leaving the session transaction open or aborted: a refusal before
 * the migrations: a drizzle transactional step would run inside it (its COMMIT
 * would also commit the hook's work), a step outside a transaction would fail with 25001, and in
 * an aborted one none would pass. The session cleanup rolls the transaction back.
 */
export async function refuseOpenTransaction(client: Client, hook: string): Promise<void> {
  const failures: unknown[] = [];
  const state = await sessionTransaction(client, failures);
  if (failures.length > 0) {
    throw failures[0];
  }
  if (state === SESSION_TRANSACTION.open || state === SESSION_TRANSACTION.failed) {
    throw new RefusalError(
      REFUSAL_REASON.hookTransaction,
      `Migrations not applied: ${hook} left an ${state === SESSION_TRANSACTION.failed ? 'aborted' : 'unfinished'} ` +
        'transaction — the migrations would run inside it. The hook must finish its own transactions (COMMIT/ROLLBACK); ' +
        'it was rolled back.',
    );
  }
}
