/**
 * The first line of a migration file that asks to run it OUTSIDE a transaction:
 * `CREATE INDEX CONCURRENTLY` and `REINDEX CONCURRENTLY` are forbidden inside a transaction
 * (25001). drizzle applies all migrations in one transaction, so without such a
 * mark an index on a large table is built under a SHARE lock, and that lock
 * stops writes.
 */
export const NO_TRANSACTION_MARKER = '-- pg-migrate:no-transaction';
