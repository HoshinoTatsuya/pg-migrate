/** An INVALID index: schema, name and table, and what decides how a check treats it. */
export interface InvalidIndex {
  readonly schema: string;
  readonly index: string;
  readonly table: string;
  /**
   * A unique index (`indisunique`). Only a unique one is an `ON CONFLICT` arbiter, so only its INVALID state
   * makes an upsert answer 42P10; an INVALID non-unique index is one no query uses.
   */
  readonly unique: boolean;
  /**
   * The index of a partitioned table (`CREATE INDEX … ON ONLY`, relkind `I`). It stays INVALID until every
   * partition has an index attached to it (`ALTER INDEX … ATTACH PARTITION`); REINDEX does not change that.
   */
  readonly partitioned: boolean;
  /** Partitions of the table with no index attached to this one (partitioned indexes only, else empty). */
  readonly unattachedPartitions: readonly string[];
  /**
   * pid of ANOTHER session that is building this index right now (`pg_stat_progress_create_index`), or
   * null. A `CREATE INDEX CONCURRENTLY` in progress is INVALID until it finishes. null also when the
   * session belongs to a role whose progress this role cannot see (no `pg_read_all_stats`).
   */
  readonly builtByPid: number | null;
}
