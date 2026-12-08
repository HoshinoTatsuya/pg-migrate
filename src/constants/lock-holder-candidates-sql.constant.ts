/**
 * The query the 55P03 hint gives the operator: the open transactions that can hold the lock the migration waited on.
 *
 * Only this database: a lock on a relation is tagged with its database (`LockRelId.dbId`, PostgreSQL
 * src/include/utils/rel.h:37-41 on REL_15_STABLE, :38-42 on REL_19_STABLE), so a session connected to another
 * database cannot hold it (the shared catalogs, `dbId` 0, are the exception; DDL on the migrated database's own
 * tables does not lock them), while `pg_stat_activity` lists the sessions of every database of the cluster. Without
 * the filter a busy cluster answers with the transactions of the neighbouring databases, and one of them gets
 * terminated for nothing.
 * Without its own pid: the query runs in an implicit transaction of its own, so the operator's session has
 * `xact_start` set and would always be in the list as a candidate.
 */
export const LOCK_HOLDER_CANDIDATES_SQL =
  'SELECT pid, application_name, state, xact_start, left(query, 120) FROM pg_stat_activity ' +
  'WHERE datname = current_database() AND pid <> pg_backend_pid() AND xact_start IS NOT NULL ORDER BY xact_start';
