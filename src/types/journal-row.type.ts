/** A row of the drizzle migrations table; `name` is `null` in a 0.45 table (no such column) or a row written by 0.45. */
export interface JournalRow {
  readonly id: number;
  readonly hash: string;
  /** `created_at` as text: a bigint of milliseconds. */
  readonly createdAt: string | null;
  readonly name: string | null;
  /** `applied_statements` as stored (JSON text); `null` when applied in full or in a table without the column. */
  readonly appliedStatements: string | null;
}
