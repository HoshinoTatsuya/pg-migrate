/**
 * drizzle's own mark of a migration that runs outside a transaction (drizzle-orm 1.0.0-rc.7 and later;
 * `drizzle-kit generate` writes it). It counts only as the first line of the file, as in drizzle.
 */
export const DRIZZLE_NO_TRANSACTION_DIRECTIVE = '-- drizzle:no-transaction';
