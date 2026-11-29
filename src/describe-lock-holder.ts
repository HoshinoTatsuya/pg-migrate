import type { Client } from 'pg';

import { LOCK_KEY_SQL, type LockKeyHash } from './constants/lock-key-hash.constant';

/**
 * Who holds the key's advisory lock: a line for the deploy log. Only in this
 * database: an advisory lock applies within a database, while `pg_locks` covers the whole cluster, and
 * a session of another database with the same key (a neighbouring service, a parallel test
 * database) does not hold the migration lock.
 */
export async function describeLockHolder(
  client: Client,
  lockKey: string,
  hash: LockKeyHash,
): Promise<string> {
  const { rows } = await client.query<{
    pid: number;
    application_name: string;
    state: string;
    since: string;
  }>(
    `SELECT a.pid, a.application_name, a.state, a.backend_start::text AS since
       FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
      WHERE l.locktype = 'advisory' AND l.granted AND l.objsubid = 1
        AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
        AND ((l.classid::bigint << 32) | l.objid::bigint) = ${LOCK_KEY_SQL[hash]}`,
    [lockKey],
  );
  if (rows.length === 0) {
    return 'the holder already released the lock';
  }
  return rows
    .map(
      (row) =>
        `held by pid ${row.pid} (${row.application_name || 'no name'}, ${row.state}, since ${row.since})`,
    )
    .join('; ');
}
