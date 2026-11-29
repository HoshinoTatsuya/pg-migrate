import type { Client } from 'pg';

import { LOCK_KEY_SQL, type LockKeyHash } from './constants/lock-key-hash.constant';

/**
 * THIS session must hold the migration lock. Behind a pooler in transaction mode
 * (PgBouncer, Odyssey), neighbouring queries go to different server connections:
 * the session advisory lock stays on another connection, and migrations run without
 * it, so two migrators would apply the same thing. Detected with one
 * query right after taking it.
 */
export async function refuseLockHeldElsewhere(
  client: Client,
  lockKey: string,
  hash: LockKeyHash,
): Promise<void> {
  const { rows } = await client.query<{ held: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM pg_locks l
        WHERE l.locktype = 'advisory' AND l.granted AND l.objsubid = 1 AND l.pid = pg_backend_pid()
          AND ((l.classid::bigint << 32) | l.objid::bigint) = ${LOCK_KEY_SQL[hash]}
     ) AS held`,
    [lockKey],
  );
  if (rows[0]?.held !== true) {
    throw new Error(
      `Migrations not applied: migration lock "${lockKey}" is taken, but not by this session — the connection goes through ` +
        'a pooler in transaction mode (PgBouncer, Odyssey), and queries land on different server connections. ' +
        'The migrator needs a direct database connection or a pooler in session mode.',
    );
  }
}
