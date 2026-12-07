/**
 * `StatementLock.mode` of a statement that creates a new object and takes no lock that blocks reads or writes
 * of an existing table (at most ACCESS SHARE on the tables it names). `formatMigrationPlan` prints it as
 * "no blocking lock".
 */
export const NO_LOCK_MODE = '—';
