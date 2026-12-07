import type { Client } from 'pg';

import { INDEX_BUILDS_HERE_SQL } from './constants/index-builds-here.constant';
import type { InvalidIndex } from './types/invalid-index.type';

/**
 * INVALID indexes of the schemas in one query, by schema and name, with what tells the legitimate states
 * apart from a failed build:
 *  - `builtByPid`: another session is building the index right now. A `CREATE INDEX CONCURRENTLY` in
 *    progress is visible to everyone with `indisvalid = false` from its first phase on; it is not a failure
 *    (yet). Read from `pg_stat_progress_create_index`, which hides the index of a session of another role
 *    from a role without `pg_read_all_stats`: such a build is not recognised, and the index counts as failed.
 *    Only builds in this database (`INDEX_BUILDS_HERE_SQL`): an oid is unique only within one.
 *  - `partitioned` and `unattachedPartitions`: the index of a partitioned table created `ON ONLY` is INVALID
 *    by design until each partition has an index attached to it. REINDEX does not validate it.
 */
export async function listInvalidIndexes(
  client: Client,
  schemas: readonly string[],
): Promise<InvalidIndex[]> {
  const { rows } = await client.query<InvalidIndex>(
    `SELECT n.nspname AS schema, c.relname AS index, t.relname AS table,
            c.relkind = 'I' AS partitioned, i.indisunique AS "unique",
            CASE WHEN c.relkind = 'I' THEN ARRAY(
              SELECT p.relname::text
                FROM pg_inherits pt
                JOIN pg_class p ON p.oid = pt.inhrelid
               WHERE pt.inhparent = i.indrelid
                 AND NOT EXISTS (
                   SELECT 1 FROM pg_inherits pi JOIN pg_index child ON child.indexrelid = pi.inhrelid
                    WHERE pi.inhparent = i.indexrelid AND child.indrelid = pt.inhrelid)
               ORDER BY p.relname
            ) ELSE ARRAY[]::text[] END AS "unattachedPartitions",
            (SELECT min(b.pid) FROM ${INDEX_BUILDS_HERE_SQL} b
              WHERE b.index_relid = i.indexrelid) AS "builtByPid"
       FROM pg_index i
       JOIN pg_class c ON c.oid = i.indexrelid
       JOIN pg_class t ON t.oid = i.indrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = ANY($1::text[]) AND NOT i.indisvalid
      ORDER BY n.nspname, c.relname`,
    [schemas],
  );
  return rows;
}
