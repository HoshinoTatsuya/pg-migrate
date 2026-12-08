import type { Client } from 'pg';

import { LOCK_KEY_SQL, type LockKeyHash } from './constants/lock-key-hash.constant';
import { REFUSAL_REASON } from './constants/refusal-reason.constant';
import { RefusalError } from './refusal.error';

/**
 * THIS session must hold the migration lock. Behind a pooler in transaction mode
 * (PgBouncer, Odyssey, Supavisor on its transaction port), neighbouring queries go to different server
 * connections: the session advisory lock stays on another connection, and migrations run without
 * it, so two migrators would apply the same thing. Checked with one query right after taking it.
 *
 * The check catches the pooler only when the query lands on another server connection. A lone migrator
 * often gets the same one back (PgBouncer reuses server connections last-in, first-out), so the check
 * passes and a later statement moves under load: behind such a pooler the outcome is undefined, and the
 * documentation says not to point the migrator at one. When it does catch it, the lock stays on the
 * other server connection (the unlock goes through the pooler as well, and a transaction-mode pooler
 * runs no reset between clients): the refusal names that backend and how to release it, because the next
 * deploy would otherwise wait for it for `lockWaitMs`. Session settings are set only after this check,
 * so a refused run leaves none behind.
 */
export async function refuseLockHeldElsewhere(
  client: Client,
  lockKey: string,
  hash: LockKeyHash,
): Promise<void> {
  const { rows } = await client.query<{ me: number; holders: number[] }>(
    `SELECT pg_backend_pid() AS me,
            ARRAY(SELECT l.pid FROM pg_locks l
                   WHERE l.locktype = 'advisory' AND l.granted AND l.objsubid = 1
                     AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
                     AND ((l.classid::bigint << 32) | l.objid::bigint) = ${LOCK_KEY_SQL[hash]}
                   ORDER BY l.pid) AS holders`,
    [lockKey],
  );
  const me = rows[0]?.me;
  const holders = rows[0]?.holders ?? [];
  if (me === undefined || !holders.includes(me)) {
    const elsewhere = holders.filter((pid) => pid !== me);
    throw new RefusalError(
      REFUSAL_REASON.lockHeldElsewhere,
      `Migrations not applied: migration lock "${lockKey}" is taken, but not by this session (backend pid ${me ?? '?'}` +
        `${elsewhere.length > 0 ? `; held by backend pid ${elsewhere.join(', ')}` : ''}) — the connection goes through ` +
        'a pooler in transaction mode (PgBouncer, Odyssey, Supavisor on its transaction port), and queries land on different ' +
        'server connections. The migrator needs a direct database connection or a pooler in session mode. ' +
        (elsewhere.length > 0
          ? `The lock stays on that server connection until it closes, and the next deploy waits for it: release it from a ` +
            `direct connection with SELECT pg_terminate_backend(${elsewhere[0]}), or restart the pooler.`
          : 'No session holds it any more.'),
    );
  }
}
