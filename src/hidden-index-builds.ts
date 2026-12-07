import type { Client } from 'pg';

import { INDEX_BUILDS_HERE_SQL } from './constants/index-builds-here.constant';

/**
 * pids of other sessions building an index this role cannot see (`pg_stat_progress_create_index` hides
 * `index_relid` of another role's session without `pg_read_all_stats`): named in a refusal, because one
 * of the refused indexes may be theirs. Only builds in this database (`INDEX_BUILDS_HERE_SQL`): a build in
 * another one cannot be one of these indexes.
 */
export async function hiddenIndexBuilds(client: Client): Promise<number[]> {
  const { rows } = await client.query<{ pid: number }>(
    `SELECT pid FROM ${INDEX_BUILDS_HERE_SQL} b WHERE index_relid IS NULL ORDER BY pid`,
  );
  return rows.map((row) => row.pid);
}
