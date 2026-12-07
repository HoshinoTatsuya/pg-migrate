/**
 * Index builds of OTHER sessions in THIS database, as a subquery for `FROM`. `pg_stat_progress_create_index`
 * lists the builds of every database of the cluster, and an oid is unique only within one database: without
 * the `datid` filter, a build elsewhere could match an index here by oid, or be named as a build this role
 * cannot see. One fragment for both readers (`listInvalidIndexes`, `hiddenIndexBuilds`), so the filter is
 * the same in both and one spec holds it.
 */
export const INDEX_BUILDS_HERE_SQL = `(SELECT * FROM pg_stat_progress_create_index
     WHERE datid = (SELECT oid FROM pg_database WHERE datname = current_database())
       AND pid <> pg_backend_pid())`;
