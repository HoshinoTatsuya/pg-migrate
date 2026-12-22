/**
 * A migration outside a transaction that stopped halfway, as drizzle-orm 1.x (rc.7 and later) records it: the
 * row exists, `applied_statements` holds the hashes of the statements already applied.
 */
export interface PartialMigration {
  /** `id` of its row in the migrations table. */
  readonly id: number;
  /** `st<number>:<sha256>` of every applied statement, in file order. */
  readonly applied: readonly string[];
}
